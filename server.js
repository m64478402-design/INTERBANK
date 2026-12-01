import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createCloudStores } from './cloud-stores.js';
import session from 'express-session';
import { rateLimit } from 'express-rate-limit';
import {
  authenticate,
  databases,
  DatabaseQueryError,
  deleteRow,
  getTableWorkspace,
  insertRow,
  updateRow
} from './database.js';
import { createReport, liveScript } from './report-builder.mjs';
import { crudPage, loginPage } from './views.js';

const app = express();
const port = Number(process.env.PORT || 3000);
const host = '127.0.0.1';
const cloud = process.env.VERCEL === '1';
const stores = cloud ? createCloudStores(session.Store) : null;
const scheme = cloud ? 'https://' : 'http://';
const trustedHosts = new Set([host + ':' + port, 'localhost:' + port]);
if (cloud) {
  trustedHosts.clear();
  for (const value of [process.env.VERCEL_URL, ...(process.env.APP_HOSTS || '').split(',')]) {
    if (value?.trim()) trustedHosts.add(value.trim().toLowerCase());
  }
  app.set('trust proxy', 1);
}
const cookieName = 'soporte.sid';

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT debe ser un puerto válido.');
}

app.disable('x-powered-by');
app.use((req, res, next) => {
  if (!trustedHosts.has(req.get('host')?.toLowerCase())) return res.sendStatus(400);
  res.set({
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff'
  });
  if (req.method === 'POST' && req.get('origin') !== scheme + req.get('host')) {
    return res.sendStatus(403);
  }
  next();
});

app.use('/assets', express.static(fileURLToPath(new URL('./public/assets/', import.meta.url))));
app.get('/assets/tabla-en-vivo.js', (_req, res) => res.type('js').send(liveScript));
app.use(express.urlencoded({ extended: false, limit: '256kb', parameterLimit: 200 }));
app.use(session({
  name: cookieName,
  secret: stores?.secret ?? randomBytes(32).toString('hex'),
  ...(stores && { store: stores.sessions }),
  resave: false,
  saveUninitialized: false,
  cookie: { secure: cloud, httpOnly: true, sameSite: 'strict', maxAge: 30 * 60 * 1000 }
}));

const loginLimiter = rateLimit({
  ...(stores && { store: stores.limiter }),
  windowMs: 5 * 60 * 1000,
  limit: 12,
  skipSuccessfulRequests: !cloud,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).send(loginPage({
    message: 'Hubo demasiados intentos. Espera unos minutos y vuelve a intentarlo.'
  }))
});

function requireSession(req, res, next) {
  if (!req.session.user || !req.session.credentials) {
    return res.redirect('/');
  }
  next();
}

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

function consumeFlash(req) {
  const flash = req.session.flash ?? null;
  delete req.session.flash;
  return flash;
}

function buildSessionUrl(query = {}) {
  const params = new URLSearchParams();
  if (query.tabla) params.set('tabla', String(query.tabla));
  if (query.pagina && Number(query.pagina) > 1) params.set('pagina', String(query.pagina));
  if (query.q) params.set('q', String(query.q));
  if (query.orden) params.set('orden', String(query.orden));
  if (query.dir === 'desc') params.set('dir', 'desc');
  if (query.nuevo === '1') params.set('nuevo', '1');
  if (query.editar) params.set('editar', String(query.editar));
  const qs = params.toString();
  return qs ? `/sesion?${qs}` : '/sesion';
}

function saveAndRedirect(req, res, url) {
  req.session.save((error) => {
    if (error) return res.sendStatus(500);
    res.redirect(303, url);
  });
}

app.get('/', (req, res) => {
  if (req.session.user && req.session.credentials) return res.redirect('/sesion');
  res.send(loginPage());
});

app.post('/login', loginLimiter, async (req, res) => {
  if (req.session.user && req.session.credentials) return res.redirect(303, '/sesion');

  const { username: input, password, database } = req.body ?? {};
  const username = typeof input === 'string' ? input : '';
  const selected = databases.includes(database) ? database : '';
  if (!username.trim() || username.length > 128 || typeof password !== 'string' ||
      !password || password.length > 128 || !selected) {
    return res.status(400).send(loginPage({
      username,
      database: selected,
      message: 'Completa el usuario, la contraseña y la base de datos.'
    }));
  }

  let user;
  try {
    user = await authenticate(username, password, selected);
  } catch {
    return res.status(503).send(loginPage({
      username,
      database: selected,
      message: 'No se pudo conectar a SQL Server. Vuelve a intentarlo en unos minutos.'
    }));
  }

  if (!user) {
    return res.status(401).send(loginPage({
      username,
      database: selected,
      message: 'Verifica tus credenciales y que tengas acceso a la base seleccionada.'
    }));
  }

  req.session.regenerate((error) => {
    if (error) return res.sendStatus(500);
    req.session.user = user;
    req.session.credentials = { username, password };
    saveAndRedirect(req, res, '/sesion');
  });
});

app.get('/sesion', requireSession, async (req, res) => {
  const { username, password } = req.session.credentials;
  const { database } = req.session.user;
  const query = req.query ?? {};
  const flash = query.actualizar === '1' ? null : consumeFlash(req);

  try {
    const workspace = await getTableWorkspace(username, password, database, query.tabla, {
      page: query.pagina,
      search: query.q,
      sortColumn: query.orden,
      sortDir: query.dir,
      editKey: query.editar
    });

    res.send(crudPage({
      user: req.session.user,
      databases,
      workspace,
      flash,
      isNew: query.nuevo === '1'
    }));
  } catch (error) {
    const message = error instanceof DatabaseQueryError
      ? error.message
      : 'No se pudo consultar la base de datos en SQL Server.';
    res.status(error instanceof DatabaseQueryError ? 400 : 503).send(crudPage({
      user: req.session.user,
      databases,
      workspace: { tables: [], selected: null, rows: [], totalRows: 0, page: 1, totalPages: 1, search: '', sortColumn: '', sortDir: 'asc', editRow: null, editKey: '', editError: '' },
      flash: { type: 'error', message },
      isNew: false
    }));
  }
});

app.get('/sesion/reporte.rdl', requireSession, (req, res) => {
  const { database } = req.session.user;
  const table = typeof req.query.tabla === 'string' ? req.query.tabla.slice(0, 257) : '';
  const server = (process.env.SQL_HOST || '172.26.35.19') + ',' + (process.env.SQL_PORT || '1433');
  res.attachment('Informe-BI-' + database + '.rdl').type('application/xml')
    .send(createReport({ database, server, table }));
});

app.post('/sesion/base', requireSession, async (req, res) => {
  const targetDb = typeof req.body?.database === 'string' ? req.body.database : '';
  if (!databases.includes(targetDb)) {
    setFlash(req, 'error', 'Base de datos no válida.');
    return saveAndRedirect(req, res, '/sesion');
  }
  if (targetDb === req.session.user.database) {
    return saveAndRedirect(req, res, '/sesion');
  }

  const { username, password } = req.session.credentials;
  try {
    const verified = await authenticate(username, password, targetDb);
    if (!verified) {
      setFlash(req, 'error', `Tu cuenta no tiene acceso a la base "${targetDb}".`);
      return saveAndRedirect(req, res, '/sesion');
    }
    req.session.user = verified;
    setFlash(req, 'success', `Base activa cambiada a "${targetDb}".`);
    return saveAndRedirect(req, res, '/sesion');
  } catch {
    setFlash(req, 'error', 'No se pudo conectar a SQL Server para cambiar de base.');
    return saveAndRedirect(req, res, '/sesion');
  }
});

app.post('/sesion/crear', requireSession, async (req, res) => {
  const { username, password } = req.session.credentials;
  const { database } = req.session.user;
  const tableName = typeof req.body?._table === 'string' ? req.body._table : '';

  try {
    await insertRow(username, password, database, tableName, req.body);
    setFlash(req, 'success', 'Registro creado correctamente.');
    return saveAndRedirect(req, res, buildSessionUrl({
      tabla: tableName,
      q: req.body?._q,
      orden: req.body?._orden,
      dir: req.body?._dir
    }));
  } catch (error) {
    setFlash(req, 'error', error instanceof DatabaseQueryError ? error.message : 'No se pudo crear el registro.');
    return saveAndRedirect(req, res, buildSessionUrl({
      tabla: tableName,
      pagina: req.body?._pagina,
      q: req.body?._q,
      orden: req.body?._orden,
      dir: req.body?._dir,
      nuevo: '1'
    }));
  }
});

app.post('/sesion/actualizar', requireSession, async (req, res) => {
  const { username, password } = req.session.credentials;
  const { database } = req.session.user;
  const tableName = typeof req.body?._table === 'string' ? req.body._table : '';
  const keyToken = typeof req.body?._key === 'string' ? req.body._key : '';

  try {
    const updated = await updateRow(username, password, database, tableName, keyToken, req.body);
    setFlash(req, updated > 0 ? 'success' : 'error', updated > 0
      ? 'Registro actualizado correctamente.'
      : 'No se encontró el registro para actualizar.');
    return saveAndRedirect(req, res, buildSessionUrl({
      tabla: tableName,
      pagina: req.body?._pagina,
      q: req.body?._q,
      orden: req.body?._orden,
      dir: req.body?._dir
    }));
  } catch (error) {
    setFlash(req, 'error', error instanceof DatabaseQueryError ? error.message : 'No se pudo actualizar el registro.');
    return saveAndRedirect(req, res, buildSessionUrl({
      tabla: tableName,
      pagina: req.body?._pagina,
      q: req.body?._q,
      orden: req.body?._orden,
      dir: req.body?._dir,
      editar: keyToken
    }));
  }
});

app.post('/sesion/eliminar', requireSession, async (req, res) => {
  const { username, password } = req.session.credentials;
  const { database } = req.session.user;
  const tableName = typeof req.body?._table === 'string' ? req.body._table : '';
  const keyToken = typeof req.body?._key === 'string' ? req.body._key : '';

  try {
    const deleted = await deleteRow(username, password, database, tableName, keyToken);
    setFlash(req, deleted > 0 ? 'success' : 'error', deleted > 0
      ? 'Registro eliminado correctamente.'
      : 'No se encontró el registro para eliminar.');
  } catch (error) {
    setFlash(req, 'error', error instanceof DatabaseQueryError ? error.message : 'No se pudo eliminar el registro.');
  }

  return saveAndRedirect(req, res, buildSessionUrl({
    tabla: tableName,
    pagina: req.body?._pagina,
    q: req.body?._q,
    orden: req.body?._orden,
    dir: req.body?._dir
  }));
});

app.post('/logout', (req, res) => {
  req.session.destroy((error) => {
    if (error) return res.sendStatus(500);
    res.clearCookie(cookieName, { secure: cloud, httpOnly: true, sameSite: 'strict' });
    res.redirect(303, '/');
  });
});

app.use((error, _req, res, _next) => {
  if (error.status === 413) return res.sendStatus(413);
  if (error.status === 400) return res.sendStatus(400);
  res.sendStatus(500);
});

export default app;

if (!cloud) app.listen(port, host, (error) => {
  if (error) {
    const message = error.code === 'EADDRINUSE'
      ? 'El puerto ' + port + ' está en uso. Puedes cambiar PORT en .env.'
      : 'No se pudo abrir el servidor local. ' + error.message;
    console.error(message);
    process.exitCode = 1;
    return;
  }
  console.log('Soporte de decisiones disponible en http://' + host + ':' + port);
});

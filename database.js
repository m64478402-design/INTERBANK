import { readFileSync } from 'node:fs';
import sql from 'mssql';

export const databases = Object.freeze(['conexionBM', 'econoBM']);

const defaultHost = '172.26.35.19';
const server = process.env.SQL_HOST || (process.env.VERCEL === '1' ? '' : defaultHost);
if (!server) throw new Error('Configura SQL_HOST en Vercel.');
const port = Number(process.env.SQL_PORT || 1433);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('SQL_PORT debe ser un puerto válido.');
}

const defaultServer = server === defaultHost && port === 1433;
const caFile = process.env.SQL_CA_FILE || (defaultServer ? new URL('./sql-server.pem', import.meta.url) : undefined);
const serverName = process.env.SQL_TLS_SERVER_NAME || (
  defaultServer && !process.env.SQL_CA_FILE && !process.env.SQL_CA_PEM ? 'SSL_Self_Signed_Fallback' : undefined
);
const tlsOptions = {
  encrypt: true,
  trustServerCertificate: false,
  serverName,
  ...((process.env.SQL_CA_PEM || caFile) && {
    cryptoCredentialsDetails: { ca: process.env.SQL_CA_PEM || readFileSync(caFile) }
  })
};

const INTEGER_RANGES = {
  tinyint: { min: 0n, max: 255n, big: false },
  smallint: { min: -32768n, max: 32767n, big: false },
  int: { min: -2147483648n, max: 2147483647n, big: false },
  bigint: { min: -9223372036854775808n, max: 9223372036854775807n, big: true }
};

const DECIMAL_TYPES = new Set(['decimal', 'numeric', 'float', 'real', 'money', 'smallmoney']);
const DATE_TYPES = new Set(['date', 'datetime', 'datetime2', 'smalldatetime', 'datetimeoffset', 'time']);
const NON_WRITABLE_TYPES = new Set(['timestamp', 'rowversion', 'binary', 'varbinary', 'image', 'geography', 'geometry', 'hierarchyid', 'sql_variant']);
const NON_SEARCHABLE_TYPES = new Set(['timestamp', 'rowversion', 'binary', 'varbinary', 'image', 'geography', 'geometry', 'hierarchyid', 'xml']);
const NON_SORTABLE_TYPES = new Set(['text', 'ntext', 'image', 'xml', 'geography', 'geometry', 'hierarchyid', 'varbinary', 'binary']);
const TEXT_TYPES = new Set(['char', 'nchar', 'varchar', 'nvarchar', 'text', 'ntext', 'xml']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class DatabaseQueryError extends Error {
  constructor(message, number = null) {
    super(message);
    this.name = 'DatabaseQueryError';
    this.number = number;
  }
}

function quoteIdent(name) {
  return '[' + String(name).replaceAll(']', ']]') + ']';
}

function isAuthError(error) {
  return error?.code === 'ELOGIN' || [18456, 4060, 916].includes(error?.number);
}

function formatSqlError(error) {
  const num = error?.number;
  if (num === 229 || num === 230) return 'No tienes permisos suficientes en SQL Server para realizar esta operación.';
  if (num === 2627 || num === 2601) return 'Ya existe un registro con esa clave o valor único.';
  if (num === 547) return 'No se puede completar por una restricción de clave foránea o validación (CHECK).';
  if (num === 515) return 'Falta un valor obligatorio (NULL no permitido).';
  if (num === 8152 || num === 2628) return 'Uno de los textos supera la longitud máxima permitida por la columna.';
  if (num === 245 || num === 241 || num === 242 || num === 8114 || num === 8115) {
    return 'Uno de los valores no coincide con el tipo de dato o rango de la columna.';
  }
  return error?.message ? `Error de SQL Server: ${error.message}` : 'No se pudo ejecutar la operación en SQL Server.';
}

async function withConnection(username, password, database, fn) {
  if (!databases.includes(database)) {
    throw new DatabaseQueryError('Base de datos no permitida.');
  }

  const pool = new sql.ConnectionPool({
    server,
    port,
    database,
    user: username,
    password,
    connectionTimeout: 5000,
    requestTimeout: 10000,
    options: { ...tlsOptions, appName: 'Soporte de decisiones' },
    pool: { min: 0, max: 1 }
  });

  try {
    await pool.connect();
    return await fn(pool);
  } catch (error) {
    if (error instanceof DatabaseQueryError || isAuthError(error)) {
      throw error;
    }
    if (error?.name === 'RequestError' || typeof error?.number === 'number') {
      throw new DatabaseQueryError(formatSqlError(error), error.number ?? null);
    }
    const code = error.originalError?.cause?.code || error.code || 'SIN_CÓDIGO';
    console.error('Error de conexión con SQL Server.', code);
    throw error;
  } finally {
    await pool.close().catch(() => {});
  }
}

export async function authenticate(username, password, database) {
  try {
    return await withConnection(username, password, database, async (pool) => {
      const { recordset } = await pool.request().query(
        'SELECT ORIGINAL_LOGIN() AS username, DB_NAME() AS [database]'
      );
      return recordset[0];
    });
  } catch (error) {
    if (isAuthError(error)) return null;
    throw error;
  }
}

function getCharLimit(col) {
  const type = col.dataType.toLowerCase();
  if (!TEXT_TYPES.has(type)) return null;
  if (col.maxLength === -1) return null;
  if (type === 'nchar' || type === 'nvarchar') return Math.floor(col.maxLength / 2);
  if (type === 'char' || type === 'varchar') return col.maxLength;
  return null;
}

export function isWritableColumn(col) {
  return !col.isIdentity && !col.isComputed && !NON_WRITABLE_TYPES.has(col.dataType.toLowerCase());
}

function parseUtcDateOnly(raw) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) throw new DatabaseQueryError(`Fecha inválida ("${raw}"). Usa el formato AAAA-MM-DD.`);
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new DatabaseQueryError(`Fecha fuera de rango ("${raw}").`);
  }
  return dt;
}

function parseUtcTimeOnly(raw) {
  const match = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?$/.exec(raw);
  if (!match) throw new DatabaseQueryError(`Hora inválida ("${raw}"). Usa HH:MM o HH:MM:SS.`);
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  const ss = Number(match[3] || 0);
  const ms = Number((match[4] || '').slice(0, 3).padEnd(3, '0'));
  if (hh > 23 || mm > 59 || ss > 59) throw new DatabaseQueryError(`Hora fuera de rango ("${raw}").`);
  return new Date(Date.UTC(1970, 0, 1, hh, mm, ss, ms));
}

function parseUtcDateTime(raw, allowOffset = false) {
  if (allowOffset && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const parsed = Date.parse(raw);
    if (!Number.isFinite(parsed)) throw new DatabaseQueryError(`Fecha y hora inválidas ("${raw}").`);
    return new Date(parsed);
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?$/.exec(raw);
  if (!match) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return parseUtcDateOnly(raw);
    throw new DatabaseQueryError(`Fecha y hora inválidas ("${raw}"). Usa AAAA-MM-DD HH:MM:SS.`);
  }
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const hh = Number(match[4]);
  const mm = Number(match[5]);
  const ss = Number(match[6] || 0);
  const ms = Number((match[7] || '').slice(0, 3).padEnd(3, '0'));
  const dt = new Date(Date.UTC(y, m - 1, d, hh, mm, ss, ms));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d ||
      hh > 23 || mm > 59 || ss > 59) {
    throw new DatabaseQueryError(`Fecha y hora fuera de rango ("${raw}").`);
  }
  return dt;
}

function resolveSqlType(col) {
  const type = col.dataType.toLowerCase();
  switch (type) {
    case 'tinyint': return sql.TinyInt();
    case 'smallint': return sql.SmallInt();
    case 'int': return sql.Int();
    case 'bigint': return sql.BigInt();
    case 'bit': return sql.Bit();
    case 'decimal': return sql.Decimal(col.precision || 18, col.scale ?? 0);
    case 'numeric': return sql.Numeric(col.precision || 18, col.scale ?? 0);
    case 'float': return sql.Float();
    case 'real': return sql.Real();
    case 'money': return sql.Money();
    case 'smallmoney': return sql.SmallMoney();
    case 'date': return sql.Date();
    case 'datetime': return sql.DateTime();
    case 'smalldatetime': return sql.SmallDateTime();
    case 'datetime2': return sql.DateTime2(col.scale ?? 7);
    case 'datetimeoffset': return sql.DateTimeOffset(col.scale ?? 7);
    case 'time': return sql.Time(col.scale ?? 7);
    case 'uniqueidentifier': return sql.UniqueIdentifier();
    case 'char': return sql.Char(col.maxLength > 0 ? col.maxLength : 1);
    case 'nchar': return sql.NChar(col.maxLength > 0 ? Math.floor(col.maxLength / 2) : 1);
    case 'varchar': return sql.VarChar(col.maxLength === -1 ? sql.MAX : col.maxLength);
    case 'nvarchar': return sql.NVarChar(col.maxLength === -1 ? sql.MAX : Math.floor(col.maxLength / 2));
    case 'text': return sql.Text();
    case 'ntext': return sql.NText();
    case 'xml': return sql.Xml();
    default: return sql.NVarChar(sql.MAX);
  }
}

function coerceColumnValue(col, rawValue, forceNull = false) {
  const type = col.dataType.toLowerCase();

  if (forceNull) {
    if (!col.isNullable) {
      throw new DatabaseQueryError(`La columna "${col.name}" no admite valores NULL.`);
    }
    return null;
  }

  if (rawValue === undefined || rawValue === null) {
    if (col.isNullable) return null;
    throw new DatabaseQueryError(`La columna "${col.name}" es obligatoria.`);
  }

  const text = String(rawValue);
  const trimmed = text.trim();

  if (trimmed === '' && !TEXT_TYPES.has(type)) {
    if (col.isNullable) return null;
    throw new DatabaseQueryError(`La columna "${col.name}" es obligatoria.`);
  }

  if (type in INTEGER_RANGES) {
    if (!/^-?\d+$/.test(trimmed)) {
      throw new DatabaseQueryError(`"${col.name}" requiere un número entero válido.`);
    }
    const parsed = BigInt(trimmed);
    const { min, max, big } = INTEGER_RANGES[type];
    if (parsed < min || parsed > max) {
      throw new DatabaseQueryError(`"${col.name}" está fuera del rango permitido para ${type}.`);
    }
    return big ? parsed : Number(parsed);
  }

  if (DECIMAL_TYPES.has(type)) {
    const normalized = trimmed.replace(',', '.');
    if (!/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(normalized)) {
      throw new DatabaseQueryError(`"${col.name}" requiere un número válido.`);
    }
    const num = Number(normalized);
    if (!Number.isFinite(num)) {
      throw new DatabaseQueryError(`"${col.name}" está fuera de rango numérico.`);
    }
    return num;
  }

  if (type === 'bit') {
    const lower = trimmed.toLowerCase();
    if (['1', 'true', 'si', 'sí', 'on'].includes(lower)) return true;
    if (['0', 'false', 'no', 'off'].includes(lower)) return false;
    throw new DatabaseQueryError(`"${col.name}" requiere un valor booleano (0 o 1).`);
  }

  if (type === 'uniqueidentifier') {
    if (!UUID_RE.test(trimmed)) {
      throw new DatabaseQueryError(`"${col.name}" requiere un UUID válido.`);
    }
    return trimmed;
  }

  if (DATE_TYPES.has(type)) {
    if (type === 'date') return parseUtcDateOnly(trimmed);
    if (type === 'time') return parseUtcTimeOnly(trimmed);
    return parseUtcDateTime(trimmed, type === 'datetimeoffset');
  }

  const charLimit = getCharLimit(col);
  if (charLimit !== null && text.length > charLimit) {
    throw new DatabaseQueryError(`"${col.name}" permite máximo ${charLimit} caracteres.`);
  }
  return text;
}

export function formatCellValue(col, value) {
  if (value === null || value === undefined) return '';
  if (Buffer.isBuffer(value)) return `[binario ${value.length} B]`;
  const type = col.dataType.toLowerCase();
  if (value instanceof Date) {
    if (type === 'date') return value.toISOString().slice(0, 10);
    if (type === 'time') return value.toISOString().slice(11, 19);
    if (type === 'datetimeoffset') return value.toISOString();
    return value.toISOString().slice(0, 19).replace('T', ' ');
  }
  if (type === 'bit') return value ? '1' : '0';
  return String(value);
}

export function formatInputValue(col, value) {
  if (value === null || value === undefined) return '';
  const type = col.dataType.toLowerCase();
  if (value instanceof Date) {
    if (type === 'date') return value.toISOString().slice(0, 10);
    if (type === 'time') return value.toISOString().slice(11, 19);
    if (type === 'datetimeoffset') return value.toISOString();
    return value.toISOString().slice(0, 19);
  }
  if (type === 'bit') return value ? '1' : '0';
  return String(value);
}

export function encodeRowKey(row, keyColumns) {
  if (!keyColumns.length) return '';
  const payload = {};
  for (const col of keyColumns) {
    const val = row[col.name];
    if (val instanceof Date) payload[col.name] = val.toISOString();
    else if (typeof val === 'bigint') payload[col.name] = val.toString();
    else payload[col.name] = val;
  }
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeRowKey(token, keyColumns) {
  if (!keyColumns.length) {
    throw new DatabaseQueryError('Esta tabla no tiene clave primaria ni índice único para editar o eliminar filas.');
  }
  if (typeof token !== 'string' || !token) {
    throw new DatabaseQueryError('Identificador de registro inválido.');
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    throw new DatabaseQueryError('Identificador de registro inválido.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new DatabaseQueryError('Identificador de registro inválido.');
  }
  return keyColumns.map((col) => {
    if (!Object.prototype.hasOwnProperty.call(parsed, col.name)) {
      throw new DatabaseQueryError('Identificador de registro incompleto.');
    }
    const raw = parsed[col.name];
    return {
      col,
      value: coerceColumnValue(col, raw, raw === null)
    };
  });
}

async function fetchTables(pool) {
  const { recordset } = await pool.request().query(`
    SELECT
      s.name AS [schemaName],
      t.name AS [tableName],
      ISNULL(SUM(CASE WHEN p.index_id IN (0, 1) THEN p.rows ELSE 0 END), 0) AS [rowCount]
    FROM sys.tables t
    INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
    LEFT JOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1)
    WHERE t.is_ms_shipped = 0 AND t.name <> 'sysdiagrams'
    GROUP BY s.name, t.name
    ORDER BY s.name ASC, t.name ASC
  `);

  return recordset.map((row) => ({
    schemaName: row.schemaName,
    tableName: row.tableName,
    fullName: `${row.schemaName}.${row.tableName}`,
    rowCount: Number(row.rowCount)
  }));
}

async function fetchTableMetadata(pool, tables, fullTableName) {
  const match = tables.find((t) => t.fullName === fullTableName);
  if (!match) {
    throw new DatabaseQueryError(`La tabla "${fullTableName}" no existe o no es accesible.`);
  }

  const req = pool.request();
  req.input('schemaName', sql.NVarChar(128), match.schemaName);
  req.input('tableName', sql.NVarChar(128), match.tableName);

  const { recordset } = await req.query(`
    SELECT
      c.column_id AS [columnId],
      c.name AS [name],
      ISNULL(TYPE_NAME(c.system_type_id), ISNULL(TYPE_NAME(c.user_type_id), 'nvarchar')) AS [dataType],
      c.max_length AS [maxLength],
      c.precision AS [precision],
      c.scale AS [scale],
      c.is_nullable AS [isNullable],
      c.is_identity AS [isIdentity],
      c.is_computed AS [isComputed],
      CAST(CASE WHEN c.default_object_id <> 0 THEN 1 ELSE 0 END AS bit) AS [hasDefault],
      CAST(CASE WHEN pk.column_id IS NOT NULL THEN 1 ELSE 0 END AS bit) AS [isKey],
      ISNULL(pk.key_ordinal, 0) AS [keyOrdinal]
    FROM sys.tables t
    INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
    INNER JOIN sys.columns c ON c.object_id = t.object_id
    OUTER APPLY (
      SELECT TOP (1) ic.column_id, ic.key_ordinal
      FROM sys.indexes i
      INNER JOIN sys.index_columns ic
        ON ic.object_id = i.object_id AND ic.index_id = i.index_id
      WHERE i.object_id = t.object_id
        AND i.is_hypothetical = 0
        AND i.is_disabled = 0
        AND i.has_filter = 0
        AND (i.is_primary_key = 1 OR i.is_unique_constraint = 1 OR i.is_unique = 1)
        AND NOT EXISTS (
          SELECT 1
          FROM sys.index_columns ic2
          INNER JOIN sys.columns c2 ON c2.object_id = ic2.object_id AND c2.column_id = ic2.column_id
          WHERE ic2.object_id = i.object_id AND ic2.index_id = i.index_id
            AND ic2.is_included_column = 0 AND c2.is_nullable = 1
        )
        AND ic.column_id = c.column_id
        AND ic.is_included_column = 0
        AND i.index_id = (
          SELECT TOP (1) i2.index_id
          FROM sys.indexes i2
          WHERE i2.object_id = t.object_id
            AND i2.is_hypothetical = 0
            AND i2.is_disabled = 0
            AND i2.has_filter = 0
            AND (i2.is_primary_key = 1 OR i2.is_unique_constraint = 1 OR i2.is_unique = 1)
            AND NOT EXISTS (
              SELECT 1
              FROM sys.index_columns ic3
              INNER JOIN sys.columns c3 ON c3.object_id = ic3.object_id AND c3.column_id = ic3.column_id
              WHERE ic3.object_id = i2.object_id AND ic3.index_id = i2.index_id
                AND ic3.is_included_column = 0 AND c3.is_nullable = 1
            )
          ORDER BY i2.is_primary_key DESC, i2.is_unique_constraint DESC, i2.index_id ASC
        )
    ) pk
    WHERE s.name = @schemaName AND t.name = @tableName
    ORDER BY c.column_id ASC
  `);

  const columns = recordset.map((col) => ({
    columnId: Number(col.columnId),
    name: col.name,
    dataType: col.dataType,
    maxLength: Number(col.maxLength),
    precision: Number(col.precision),
    scale: Number(col.scale),
    isNullable: Boolean(col.isNullable),
    isIdentity: Boolean(col.isIdentity),
    isComputed: Boolean(col.isComputed),
    hasDefault: Boolean(col.hasDefault),
    isKey: Boolean(col.isKey),
    keyOrdinal: Number(col.keyOrdinal),
    isSortable: !NON_SORTABLE_TYPES.has(col.dataType.toLowerCase()),
    isWritable: isWritableColumn({
      isIdentity: Boolean(col.isIdentity),
      isComputed: Boolean(col.isComputed),
      dataType: col.dataType
    }),
    charLimit: getCharLimit({ dataType: col.dataType, maxLength: Number(col.maxLength) })
  }));

  const keyColumns = columns
    .filter((c) => c.isKey)
    .sort((a, b) => a.keyOrdinal - b.keyOrdinal);

  return {
    ...match,
    qualifiedName: `${quoteIdent(match.schemaName)}.${quoteIdent(match.tableName)}`,
    columns,
    keyColumns
  };
}

export async function getTableWorkspace(username, password, database, requestedTable, options = {}) {
  return withConnection(username, password, database, async (pool) => {
    const tables = await fetchTables(pool);
    if (!tables.length) {
      return { tables, selected: null, rows: [], totalRows: 0, page: 1, totalPages: 1, editRow: null };
    }

    const activeTableName = tables.some((t) => t.fullName === requestedTable)
      ? requestedTable
      : tables[0].fullName;

    try {
      const selected = await fetchTableMetadata(pool, tables, activeTableName);

      const pageSize = 20;
      const rawPage = Number(options.page || 1);
      const search = typeof options.search === 'string' ? options.search.trim().slice(0, 100) : '';
      const sortDir = options.sortDir === 'desc' ? 'DESC' : 'ASC';

      const sortableCols = selected.columns.filter((c) => !NON_SORTABLE_TYPES.has(c.dataType.toLowerCase()));
      const requestedSort = sortableCols.find((c) => c.name === options.sortColumn);
      const defaultSort = selected.keyColumns.filter((c) => !NON_SORTABLE_TYPES.has(c.dataType.toLowerCase()));

      const orderClause = requestedSort
        ? `${quoteIdent(requestedSort.name)} ${sortDir}`
        : defaultSort.length
          ? defaultSort.map((c) => `${quoteIdent(c.name)} ASC`).join(', ')
          : sortableCols.length
            ? `${quoteIdent(sortableCols[0].name)} ASC`
            : '(SELECT NULL)';

      let whereClause = '';
      const searchableCols = selected.columns.filter((c) => !NON_SEARCHABLE_TYPES.has(c.dataType.toLowerCase()));
      if (search && searchableCols.length) {
        whereClause = 'WHERE (' + searchableCols
          .map((c) => `TRY_CONVERT(nvarchar(4000), ${quoteIdent(c.name)}) LIKE @q ESCAPE '\\'`)
          .join(' OR ') + ')';
      }

      const countReq = pool.request();
      if (whereClause) {
        const escaped = search.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_').replaceAll('[', '\\[');
        countReq.input('q', sql.NVarChar(250), `%${escaped}%`);
      }
      const countResult = await countReq.query(
        `SELECT COUNT_BIG(*) AS [total] FROM ${selected.qualifiedName} ${whereClause}`
      );
      const totalRows = Number(countResult.recordset[0]?.total ?? 0);
      const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
      const page = Number.isInteger(rawPage) && rawPage >= 1 ? Math.min(rawPage, totalPages) : 1;
      const offset = (page - 1) * pageSize;

      const rowsReq = pool.request();
      if (whereClause) {
        const escaped = search.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_').replaceAll('[', '\\[');
        rowsReq.input('q', sql.NVarChar(250), `%${escaped}%`);
      }
      rowsReq.input('offset', sql.Int(), offset);
      rowsReq.input('limit', sql.Int(), pageSize);

      const selectCols = selected.columns.map((c) => quoteIdent(c.name)).join(', ');
      const dataResult = await rowsReq.query(
        `SELECT ${selectCols}
         FROM ${selected.qualifiedName}
         ${whereClause}
         ORDER BY ${orderClause}
         OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`
      );

      let editRow = null;
      let editError = '';
      if (options.editKey && selected.keyColumns.length) {
        try {
          const keyPairs = decodeRowKey(options.editKey, selected.keyColumns);
          const editReq = pool.request();
          const whereParts = keyPairs.map((pair, idx) => {
            const paramName = `pk_${idx}`;
            editReq.input(paramName, resolveSqlType(pair.col), pair.value);
            return `${quoteIdent(pair.col.name)} = @${paramName}`;
          });
          const editRes = await editReq.query(
            `SELECT TOP (1) ${selectCols} FROM ${selected.qualifiedName} WHERE ${whereParts.join(' AND ')}`
          );
          editRow = editRes.recordset[0] ?? null;
          if (!editRow) editError = 'El registro seleccionado ya no existe.';
        } catch (error) {
          editError = error instanceof DatabaseQueryError ? error.message : 'No se pudo cargar el registro.';
        }
      }

      return {
        tables,
        selected,
        rows: dataResult.recordset,
        totalRows,
        page,
        totalPages,
        search,
        sortColumn: requestedSort ? requestedSort.name : '',
        sortDir: sortDir.toLowerCase(),
        editRow,
        editKey: editRow ? options.editKey : '',
        editError
      };
    } catch (error) {
      if (error instanceof DatabaseQueryError) {
        return {
          tables,
          selected: null,
          rows: [],
          totalRows: 0,
          page: 1,
          totalPages: 1,
          search: '',
          sortColumn: '',
          sortDir: 'asc',
          editRow: null,
          editKey: '',
          editError: error.message
        };
      }
      throw error;
    }
  });
}

export async function insertRow(username, password, database, tableName, body) {
  return withConnection(username, password, database, async (pool) => {
    const tables = await fetchTables(pool);
    const meta = await fetchTableMetadata(pool, tables, tableName);

    const insertCols = [];
    const req = pool.request();

    for (const col of meta.columns) {
      if (!col.isWritable) continue;

      const fieldKey = `col_${col.columnId}`;
      const nullKey = `null_${col.columnId}`;
      const forceNull = body?.[nullKey] === '1';
      const rawVal = body?.[fieldKey];
      const textVal = rawVal === undefined || rawVal === null ? '' : String(rawVal);

      if (col.hasDefault && !forceNull && textVal.trim() === '') {
        continue;
      }

      const coerced = coerceColumnValue(col, rawVal, forceNull);
      const paramName = `p_${col.columnId}`;
      req.input(paramName, resolveSqlType(col), coerced);
      insertCols.push({ name: col.name, paramName });
    }

    if (!insertCols.length) {
      await req.query(`INSERT INTO ${meta.qualifiedName} DEFAULT VALUES`);
      return;
    }

    const colSql = insertCols.map((c) => quoteIdent(c.name)).join(', ');
    const valSql = insertCols.map((c) => `@${c.paramName}`).join(', ');
    await req.query(`INSERT INTO ${meta.qualifiedName} (${colSql}) VALUES (${valSql})`);
  });
}

export async function updateRow(username, password, database, tableName, keyToken, body) {
  return withConnection(username, password, database, async (pool) => {
    const tables = await fetchTables(pool);
    const meta = await fetchTableMetadata(pool, tables, tableName);
    const keyPairs = decodeRowKey(keyToken, meta.keyColumns);
    const keyNames = new Set(meta.keyColumns.map((c) => c.name));

    const req = pool.request();
    const setClauses = [];

    for (const col of meta.columns) {
      if (!col.isWritable || keyNames.has(col.name)) continue;

      const fieldKey = `col_${col.columnId}`;
      const nullKey = `null_${col.columnId}`;
      const forceNull = body?.[nullKey] === '1';
      const coerced = coerceColumnValue(col, body?.[fieldKey], forceNull);
      const paramName = `p_${col.columnId}`;
      req.input(paramName, resolveSqlType(col), coerced);
      setClauses.push(`${quoteIdent(col.name)} = @${paramName}`);
    }

    if (!setClauses.length) {
      throw new DatabaseQueryError('Esta tabla no tiene columnas editables fuera de su clave.');
    }

    const whereClauses = keyPairs.map((pair, idx) => {
      const paramName = `pk_${idx}`;
      req.input(paramName, resolveSqlType(pair.col), pair.value);
      return `${quoteIdent(pair.col.name)} = @${paramName}`;
    });

    const result = await req.query(
      `UPDATE ${meta.qualifiedName} SET ${setClauses.join(', ')} WHERE ${whereClauses.join(' AND ')}`
    );
    return result.rowsAffected[0] ?? 0;
  });
}

export async function deleteRow(username, password, database, tableName, keyToken) {
  return withConnection(username, password, database, async (pool) => {
    const tables = await fetchTables(pool);
    const meta = await fetchTableMetadata(pool, tables, tableName);
    const keyPairs = decodeRowKey(keyToken, meta.keyColumns);

    const req = pool.request();
    const whereClauses = keyPairs.map((pair, idx) => {
      const paramName = `pk_${idx}`;
      req.input(paramName, resolveSqlType(pair.col), pair.value);
      return `${quoteIdent(pair.col.name)} = @${paramName}`;
    });

    const result = await req.query(
      `DELETE FROM ${meta.qualifiedName} WHERE ${whereClauses.join(' AND ')}`
    );
    return result.rowsAffected[0] ?? 0;
  });
}

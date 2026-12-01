import { databases, encodeRowKey, formatCellValue, formatInputValue } from './database.js';

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => entities[character]);
}

function layout(title, content, wide = false) {
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} | Soporte de decisiones</title>
  <link rel="stylesheet" href="/assets/styles.css">
  <script src="/assets/login.js" defer></script>
  ${wide ? '<script src="/assets/tabla-en-vivo.js" defer></script>' : ''}
</head>
<body${wide ? ' class="is-workspace"' : ''}>
  ${content}
</body>
</html>`;
}

export function loginPage({ username = '', database = '', message = '' } = {}) {
  return layout('Iniciar sesión · Interbank', `
  <main class="shell">
    <aside class="brand" aria-label="Interbank Soporte de decisiones">
      <div class="brand-badge">
        <span class="mark" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="brand-name">Interbank</span>
      </div>
      <p>Soporte de<br> decisiones</p>
      <span class="brand-caption">Portal interno de gestión de datos</span>
      <div class="graphic" aria-hidden="true"><span></span><span></span><span></span></div>
    </aside>
    <section class="panel" aria-labelledby="page-title">
      <div class="panel-inner">
        <header>
          <span class="eyebrow">Sistema Interbank</span>
          <h1 id="page-title">Iniciar sesión</h1>
          <p>Accede a las bases del proyecto con tus credenciales de SQL Server.</p>
        </header>
        ${message ? `<p class="alert" role="alert">${escapeHtml(message)}</p>` : ''}
        <form method="post" action="/login">
          <div class="field">
            <label for="database">Base de datos</label>
            <select name="database" id="database" required>
              <option value="" disabled${database ? '' : ' selected'}>Selecciona una base de datos</option>
              ${databases.map(name => `<option${name === database ? ' selected' : ''} value="${name}">${name}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="username">Usuario</label>
            <input name="username" id="username" type="text" value="${escapeHtml(username)}"
              placeholder="Usuario de SQL Server" autocomplete="username" maxlength="128" required>
          </div>
          <div class="field">
            <label for="password">Contraseña</label>
            <div class="password">
              <input name="password" id="password" type="password" autocomplete="current-password"
                maxlength="128" required>
              <button type="button" class="toggle" aria-controls="password" hidden>Mostrar</button>
            </div>
          </div>
          <button class="primary" type="submit">Ingresar <span aria-hidden="true">→</span></button>
        </form>
      </div>
    </section>
  </main>`);
}

function sessionHref({ tabla, pagina, q, orden, dir, nuevo, editar } = {}) {
  const params = new URLSearchParams();
  if (tabla) params.set('tabla', tabla);
  if (pagina && Number(pagina) > 1) params.set('pagina', String(pagina));
  if (q) params.set('q', q);
  if (orden) params.set('orden', orden);
  if (dir === 'desc') params.set('dir', 'desc');
  if (nuevo) params.set('nuevo', '1');
  if (editar) params.set('editar', editar);
  const qs = params.toString();
  return qs ? `/sesion?${qs}` : '/sesion';
}

function renderFieldInput(col, currentValue, isEdit) {
  const type = col.dataType.toLowerCase();
  const inputId = `field-${col.columnId}`;
  const name = `col_${col.columnId}`;
  const isReadOnly = !col.isWritable || (isEdit && col.isKey);

  if (isReadOnly) {
    const display = currentValue === null || currentValue === undefined
      ? (col.isIdentity ? '(Autonumérico)' : col.isComputed ? '(Calculada)' : 'NULL')
      : formatCellValue(col, currentValue);
    const reason = col.isIdentity ? 'Identidad' : col.isComputed ? 'Calculada' : col.isKey ? 'Clave' : 'Solo lectura';
    return `
      <div class="field">
        <label for="${inputId}">${escapeHtml(col.name)} <span class="type-tag">${escapeHtml(type)} · ${reason}</span></label>
        <input id="${inputId}" type="text" value="${escapeHtml(display)}" disabled>
      </div>`;
  }

  const isNull = currentValue === null || currentValue === undefined;
  const valStr = isNull ? '' : formatInputValue(col, currentValue);

  if (type === 'bit') {
    const selectedNull = isEdit && isNull ? ' selected' : (!isEdit && col.isNullable && col.hasDefault ? ' selected' : '');
    const selectedTrue = !isNull && (valStr === '1' || valStr === 'true') ? ' selected' : '';
    const selectedFalse = !isNull && (valStr === '0' || valStr === 'false') ? ' selected' : '';
    return `
      <div class="field">
        <label for="${inputId}">${escapeHtml(col.name)} <span class="type-tag">bit</span></label>
        <select id="${inputId}" name="${name}"${col.isNullable ? '' : ' required'}>
          ${col.isNullable ? `<option value=""${selectedNull}>${!isEdit && col.hasDefault ? '(Valor por defecto / NULL)' : 'NULL'}</option>` : ''}
          <option value="1"${selectedTrue}>Sí (1)</option>
          <option value="0"${selectedFalse}>No (0)</option>
        </select>
      </div>`;
  }

  const reqAttr = (!col.isNullable && !( !isEdit && col.hasDefault )) ? ' required' : '';
  const placeholder = !isEdit && col.hasDefault ? 'Valor por defecto si se deja vacío' : '';
  const maxAttr = col.charLimit ? ` maxlength="${col.charLimit}"` : '';

  let controlHtml;
  if (type === 'date') {
    controlHtml = `<input id="${inputId}" name="${name}" type="date" value="${escapeHtml(valStr)}"${reqAttr}>`;
  } else if (type === 'datetime' || type === 'datetime2' || type === 'smalldatetime') {
    controlHtml = `<input id="${inputId}" name="${name}" type="datetime-local" step="any" value="${escapeHtml(valStr)}"${reqAttr}>`;
  } else if (type === 'time') {
    controlHtml = `<input id="${inputId}" name="${name}" type="time" step="any" value="${escapeHtml(valStr)}"${reqAttr}>`;
  } else if (type === 'tinyint' || type === 'smallint' || type === 'int') {
    controlHtml = `<input id="${inputId}" name="${name}" type="number" step="1" value="${escapeHtml(valStr)}" placeholder="${escapeHtml(placeholder)}"${reqAttr}>`;
  } else if (type === 'bigint') {
    controlHtml = `<input id="${inputId}" name="${name}" type="text" inputmode="numeric" value="${escapeHtml(valStr)}" placeholder="${escapeHtml(placeholder)}"${reqAttr}>`;
  } else if (['decimal', 'numeric', 'float', 'real', 'money', 'smallmoney'].includes(type)) {
    controlHtml = `<input id="${inputId}" name="${name}" type="text" inputmode="decimal" value="${escapeHtml(valStr)}" placeholder="${escapeHtml(placeholder)}"${reqAttr}>`;
  } else if (type === 'text' || type === 'ntext' || type === 'xml' || (col.maxLength === -1) || (col.charLimit && col.charLimit > 200)) {
    controlHtml = `<textarea id="${inputId}" name="${name}" rows="2"${maxAttr} placeholder="${escapeHtml(placeholder)}"${reqAttr}>${escapeHtml(valStr)}</textarea>`;
  } else {
    controlHtml = `<input id="${inputId}" name="${name}" type="text" value="${escapeHtml(valStr)}"${maxAttr} placeholder="${escapeHtml(placeholder)}"${reqAttr}>`;
  }

  const nullToggle = col.isNullable
    ? `<label class="null-check"><input type="checkbox" name="null_${col.columnId}" value="1" data-null-toggle="${inputId}"${isEdit && isNull ? ' checked' : ''}> NULL</label>`
    : '';

  return `
    <div class="field">
      <div class="field-head">
        <label for="${inputId}">${escapeHtml(col.name)} <span class="type-tag">${escapeHtml(type)}${col.charLimit ? `(${col.charLimit})` : ''}</span></label>
        ${nullToggle}
      </div>
      ${controlHtml}
    </div>`;
}

function renderRecordForm({ selected, editRow, editKey, isNew, state }) {
  const isEdit = Boolean(editRow && editKey);
  if (!isEdit && !isNew) return '';

  const action = isEdit ? '/sesion/actualizar' : '/sesion/crear';
  const title = isEdit
    ? `Editar registro en ${selected.fullName}`
    : `Nuevo registro en ${selected.fullName}`;
  const cancelUrl = sessionHref({
    tabla: selected.fullName,
    pagina: state.page,
    q: state.search,
    orden: state.sortColumn,
    dir: state.sortDir
  });

  const fields = selected.columns.map((col) => {
    const value = isEdit ? editRow[col.name] : undefined;
    return renderFieldInput(col, value, isEdit);
  }).join('');

  return `
    <section class="card form-card" aria-label="${escapeHtml(title)}">
      <div class="card-head">
        <h2>${escapeHtml(title)}</h2>
        <a class="btn ghost" href="${cancelUrl}">Cancelar</a>
      </div>
      <form method="post" action="${action}">
        <input type="hidden" name="_table" value="${escapeHtml(selected.fullName)}">
        <input type="hidden" name="_pagina" value="${state.page}">
        <input type="hidden" name="_q" value="${escapeHtml(state.search)}">
        <input type="hidden" name="_orden" value="${escapeHtml(state.sortColumn)}">
        <input type="hidden" name="_dir" value="${escapeHtml(state.sortDir)}">
        ${isEdit ? `<input type="hidden" name="_key" value="${escapeHtml(editKey)}">` : ''}
        <div class="form-grid">${fields}</div>
        <div class="form-actions">
          <button class="btn primary-btn" type="submit">${isEdit ? 'Guardar cambios' : 'Crear registro'}</button>
          <a class="btn ghost" href="${cancelUrl}">Cancelar</a>
        </div>
      </form>
    </section>`;
}

export function crudPage({ user, databases: dbList, workspace, flash, isNew = false }) {
  const { tables, selected, rows, totalRows, page, totalPages, search, sortColumn, sortDir, editRow, editKey, editError } = workspace;
  const hasWritable = selected ? selected.columns.some(c => c.isWritable) : false;
  const hasKey = selected ? selected.keyColumns.length > 0 : false;
  const baseState = {
    tabla: selected?.fullName || '',
    pagina: page,
    q: search,
    orden: sortColumn,
    dir: sortDir
  };

  const dbButtons = dbList.map((db) => {
    const active = db === user.database;
    return `<button type="submit" name="database" value="${escapeHtml(db)}" class="db-pill${active ? ' active' : ''}"${active ? ' aria-current="true"' : ''}>${escapeHtml(db)}</button>`;
  }).join('');

  const sidebarItems = tables.length
    ? tables.map((t) => {
        const active = selected && t.fullName === selected.fullName;
        const href = sessionHref({ tabla: t.fullName });
        return `
          <li>
            <a class="table-link${active ? ' active' : ''}" href="${href}">
              <span class="table-name">${escapeHtml(t.fullName)}</span>
              <span class="row-badge">${t.rowCount}</span>
            </a>
          </li>`;
      }).join('')
    : '<li class="empty-tables">No hay tablas de usuario visibles en esta base.</li>';

  let mainContent = '';
  if (!selected) {
    mainContent = `
      <div class="card empty-card">
        <h2>${tables.length ? 'No se pudo abrir la tabla' : 'Sin tablas disponibles'}</h2>
        <p>${tables.length
          ? 'Selecciona otra tabla en el menú lateral o cambia de base de datos.'
          : `La base <strong>${escapeHtml(user.database)}</strong> no tiene tablas de usuario visibles para <strong>${escapeHtml(user.username)}</strong>.`}</p>
      </div>`;
  } else {
    const newUrl = sessionHref({ ...baseState, nuevo: true });
    const clearSearchUrl = sessionHref({ tabla: selected.fullName, orden: sortColumn, dir: sortDir });

    const headersHtml = selected.columns.map((col) => {
      const isSorted = sortColumn === col.name;
      const nextDir = isSorted && sortDir === 'asc' ? 'desc' : 'asc';
      const sortArrow = isSorted ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';
      const pkBadge = col.isKey ? '<span class="pk-badge" title="Clave de fila">PK</span>' : '';
      const labelHtml = col.isSortable
        ? `<a class="sort-link" href="${sessionHref({ tabla: selected.fullName, q: search, orden: col.name, dir: nextDir })}">${escapeHtml(col.name)}${sortArrow}</a>`
        : `<span>${escapeHtml(col.name)}</span>`;
      return `<th><div class="th-inner">${pkBadge}${labelHtml}</div><span class="th-type">${escapeHtml(col.dataType)}</span></th>`;
    }).join('');

    const rowsHtml = rows.length
      ? rows.map((row) => {
          const rowKey = hasKey ? encodeRowKey(row, selected.keyColumns) : '';
          const cells = selected.columns.map((col) => {
            const val = row[col.name];
            if (val === null || val === undefined) {
              return '<td><span class="null-pill">NULL</span></td>';
            }
            const formatted = formatCellValue(col, val);
            if (col.dataType.toLowerCase() === 'bit') {
              return `<td><span class="bit-pill">${val ? 'Sí (1)' : 'No (0)'}</span></td>`;
            }
            const truncated = formatted.length > 120 ? formatted.slice(0, 117) + '...' : formatted;
            return `<td title="${escapeHtml(formatted)}">${escapeHtml(truncated)}</td>`;
          }).join('');

          const actionsCell = hasKey
            ? `<td class="actions-cell">
                <a class="btn small ghost" href="${sessionHref({ ...baseState, editar: rowKey })}">Editar</a>
                <form method="post" action="/sesion/eliminar" class="inline-form" data-confirm="¿Seguro que deseas eliminar este registro?">
                  <input type="hidden" name="_table" value="${escapeHtml(selected.fullName)}">
                  <input type="hidden" name="_key" value="${escapeHtml(rowKey)}">
                  <input type="hidden" name="_pagina" value="${page}">
                  <input type="hidden" name="_q" value="${escapeHtml(search)}">
                  <input type="hidden" name="_orden" value="${escapeHtml(sortColumn)}">
                  <input type="hidden" name="_dir" value="${escapeHtml(sortDir)}">
                  <button class="btn small danger" type="submit">Eliminar</button>
                </form>
              </td>`
            : '';

          return `<tr>${cells}${actionsCell}</tr>`;
        }).join('')
      : `<tr><td colspan="${selected.columns.length + (hasKey ? 1 : 0)}" class="empty-row">No hay registros para mostrar${search ? ` con "${escapeHtml(search)}"` : ''}.</td></tr>`;

    const prevUrl = page > 1 ? sessionHref({ ...baseState, pagina: page - 1 }) : '';
    const nextUrl = page < totalPages ? sessionHref({ ...baseState, pagina: page + 1 }) : '';

    mainContent = `
      <div class="toolbar card">
        <div class="toolbar-info">
          <h1 id="page-title">${escapeHtml(selected.fullName)}</h1>
          <p id="tabla-conteo">${totalRows} registro${totalRows === 1 ? '' : 's'}${search ? ` filtrado${totalRows === 1 ? '' : 's'}` : ''} · ${selected.columns.length} columnas${hasKey ? '' : ' · Sin clave única (solo lectura/inserción)'}</p>
        </div>
        <div class="toolbar-actions">
          <a class="btn ghost" href="/sesion/reporte.rdl?tabla=${encodeURIComponent(selected.fullName)}">Informe Report Builder</a>
          <form method="get" action="/sesion" class="search-form">
            <input type="hidden" name="tabla" value="${escapeHtml(selected.fullName)}">
            ${sortColumn ? `<input type="hidden" name="orden" value="${escapeHtml(sortColumn)}">` : ''}
            ${sortDir === 'desc' ? '<input type="hidden" name="dir" value="desc">' : ''}
            <input type="search" name="q" value="${escapeHtml(search)}" placeholder="Buscar en registros..." aria-label="Buscar en registros">
            <button class="btn ghost" type="submit">Buscar</button>
            ${search ? `<a class="btn ghost" href="${clearSearchUrl}">Limpiar</a>` : ''}
          </form>
          ${hasWritable ? `<a class="btn primary-btn" href="${newUrl}">+ Nuevo registro</a>` : ''}
        </div>
      </div>
      ${renderRecordForm({ selected, editRow, editKey, isNew, state: { page, search, sortColumn, sortDir } })}
      <p id="tabla-estado">Actualización automática cada 15 segundos.</p>
      <section id="tabla-registros" class="card table-card" aria-label="Registros de la tabla">
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                ${headersHtml}
                ${hasKey ? '<th>Acciones</th>' : ''}
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <div class="pagination">
          <span>Página ${page} de ${totalPages}</span>
          <div class="page-links">
            ${prevUrl ? `<a class="btn small ghost" href="${prevUrl}">← Anterior</a>` : '<span class="btn small ghost disabled">← Anterior</span>'}
            ${nextUrl ? `<a class="btn small ghost" href="${nextUrl}">Siguiente →</a>` : '<span class="btn small ghost disabled">Siguiente →</span>'}
          </div>
        </div>
      </section>`;
  }

  return layout(`${user.database} · Interbank`, `
  <div class="workspace">
    <header class="topbar">
      <div class="topbar-brand">
        <span class="mark compact" aria-hidden="true"><i></i><i></i><i></i></span>
        <div>
          <span class="topbar-title">Interbank <span class="topbar-dot" aria-hidden="true">·</span> Soporte de decisiones</span>
          <span class="topbar-sub">Gestión de datos y registros en SQL Server</span>
        </div>
      </div>
      <form method="post" action="/sesion/base" class="db-switcher" aria-label="Cambiar base de datos">
        <span class="db-label">Base activa:</span>
        ${dbButtons}
      </form>
      <div class="topbar-user">
        <span class="user-pill">${escapeHtml(user.username)}</span>
        <form method="post" action="/logout" class="inline-form">
          <button class="btn topbar-btn" type="submit">Cerrar sesión</button>
        </form>
      </div>
    </header>

    <div class="workspace-body">
      <aside class="sidebar card" aria-label="Tablas de la base de datos">
        <div class="sidebar-head">
          <h2>Tablas (${tables.length})</h2>
          <span>${escapeHtml(user.database)}</span>
        </div>
        <ul class="table-list">${sidebarItems}</ul>
      </aside>

      <main class="crud-main" aria-labelledby="page-title">
        ${flash ? `<p class="alert${flash.type === 'success' ? ' success' : ''}" role="alert">${escapeHtml(flash.message)}</p>` : ''}
        ${editError ? `<p class="alert" role="alert">${escapeHtml(editError)}</p>` : ''}
        ${mainContent}
      </main>
    </div>
  </div>`, true);
}

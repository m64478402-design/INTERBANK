const xml = (value) => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
})[char]);

const catalog = `
SELECT s.name AS Esquema, t.name AS Tabla, CONVERT(nvarchar(257), s.name + N'.' + t.name) AS Clave,
       COALESCE(SUM(p.rows), 0) AS Registros
FROM sys.tables AS t
JOIN sys.schemas AS s ON s.schema_id = t.schema_id
LEFT JOIN sys.partitions AS p ON p.object_id = t.object_id AND p.index_id IN (0, 1)
WHERE t.is_ms_shipped = 0 AND t.name <> N'sysdiagrams'
  AND HAS_PERMS_BY_NAME(QUOTENAME(s.name) + N'.' + QUOTENAME(t.name), N'OBJECT', N'SELECT') = 1
GROUP BY s.name, t.name
ORDER BY s.name, t.name;`.trim();

const firstTable = catalog.replace('SELECT s.name', 'SELECT TOP (1) s.name');

const detail = `
SET NOCOUNT ON;
DECLARE @obj int, @nombre nvarchar(517), @proyeccion nvarchar(max), @valores nvarchar(max), @orden nvarchar(max);
SELECT TOP (1) @obj = t.object_id, @nombre = QUOTENAME(s.name) + N'.' + QUOTENAME(t.name)
FROM sys.tables AS t
JOIN sys.schemas AS s ON s.schema_id = t.schema_id
WHERE s.name + N'.' + t.name = @Tabla AND t.is_ms_shipped = 0 AND t.name <> N'sysdiagrams'
  AND HAS_PERMS_BY_NAME(QUOTENAME(s.name) + N'.' + QUOTENAME(t.name), N'OBJECT', N'SELECT') = 1
ORDER BY t.object_id;

SELECT @valores = STRING_AGG(CONVERT(nvarchar(max),
    N'(' + CONVERT(nvarchar(12), c.column_id) + N',N' + QUOTENAME(c.name, N'''') +
    N',d.C' + CONVERT(nvarchar(12), c.column_id) + N')'), N',')
    WITHIN GROUP (ORDER BY c.column_id),
  @proyeccion = STRING_AGG(CONVERT(nvarchar(max),
    N'TRY_CONVERT(nvarchar(4000), d.' + QUOTENAME(c.name) + N') AS C' + CONVERT(nvarchar(12), c.column_id)), N',')
    WITHIN GROUP (ORDER BY c.column_id)
FROM sys.columns AS c
WHERE c.object_id = @obj AND c.is_hidden = 0
  AND c.system_type_id IN (36,40,41,42,43,48,52,56,58,59,60,61,62,98,99,104,106,108,122,127,167,175,231,239,241);

IF @valores IS NULL
BEGIN
  SELECT CONVERT(bigint, NULL) AS Fila, CONVERT(nvarchar(128), NULL) AS Campo,
         CONVERT(nvarchar(4000), NULL) AS Valor WHERE 1 = 0;
  RETURN;
END;

SELECT @orden = STRING_AGG(CONVERT(nvarchar(max), N'd.' + QUOTENAME(c.name)), N',')
    WITHIN GROUP (ORDER BY ic.key_ordinal)
FROM sys.indexes AS i
JOIN sys.index_columns AS ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
JOIN sys.columns AS c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
WHERE i.object_id = @obj AND i.is_primary_key = 1 AND ic.key_ordinal > 0;

DECLARE @sql nvarchar(max) = N'
  SELECT d.FilaReporte, v.Campo, v.Valor
  FROM (
    SELECT TOP (25) ROW_NUMBER() OVER (ORDER BY ' + COALESCE(@orden, N'(SELECT NULL)') + N') AS FilaReporte, ' + @proyeccion + N'
    FROM ' + @nombre + N' AS d
    ORDER BY FilaReporte
  ) AS d
  CROSS APPLY (VALUES ' + @valores + N') AS v(Posicion, Campo, Valor)
  ORDER BY d.FilaReporte, v.Posicion;';
EXEC sys.sp_executesql @sql WITH RESULT SETS ((Fila bigint, Campo nvarchar(128), Valor nvarchar(4000)));`.trim();

const widths = [1.1, 2.1, 4.1];
const fullWidth = widths.reduce((sum, value) => sum + value, 0);
const navy = '#173345';
const green = '#08785B';

function box(name, value, {top, size = 10, color = navy, fill, format, bold = false, align = 'Left'} = {}) {
  return `<Textbox Name="${name}"><CanGrow>true</CanGrow><KeepTogether>true</KeepTogether>
    <Paragraphs><Paragraph><TextRuns><TextRun><Value>${xml(value)}</Value><Style>
      <FontFamily>Segoe UI</FontFamily><FontSize>${size}pt</FontSize><Color>${color}</Color>
      ${bold ? '<FontWeight>Bold</FontWeight>' : ''}${format ? '<Format>' + format + '</Format>' : ''}
    </Style></TextRun></TextRuns><Style><TextAlign>${align}</TextAlign></Style></Paragraph></Paragraphs>
    ${top == null ? '' : `<Top>${top}in</Top><Height>0.34in</Height><Width>${fullWidth}in</Width>`}
    <Style>${fill ? '<BackgroundColor>' + fill + '</BackgroundColor>' : ''}
      <PaddingLeft>5pt</PaddingLeft><PaddingRight>5pt</PaddingRight><PaddingTop>3pt</PaddingTop><PaddingBottom>3pt</PaddingBottom>
    </Style></Textbox>`;
}

function grid(name, dataset, top, labels, expressions, numericIndex) {
  const cell = (value, i, header) => '<TablixCell><CellContents>' + box(
    name + (header ? 'H' : 'V') + i, value, {
      color: header ? '#FFFFFF' : navy, bold: header, align: numericIndex === i ? 'Right' : 'Left',
      format: !header && numericIndex === i ? '#,##0' : undefined,
      fill: header ? green : '=IIf(RowNumber(Nothing) Mod 2 = 0, "#EAF4F0", "#FFFFFF")'
    }) + '</CellContents></TablixCell>';
  return `<Tablix Name="${name}"><TablixBody>
    <TablixColumns>${widths.map(w => `<TablixColumn><Width>${w}in</Width></TablixColumn>`).join('')}</TablixColumns>
    <TablixRows>
      <TablixRow><Height>0.27in</Height><TablixCells>${labels.map((value, i) => cell(value, i, true)).join('')}</TablixCells></TablixRow>
      <TablixRow><Height>0.25in</Height><TablixCells>${expressions.map((value, i) => cell(value, i, false)).join('')}</TablixCells></TablixRow>
    </TablixRows></TablixBody>
    <TablixColumnHierarchy><TablixMembers><TablixMember/><TablixMember/><TablixMember/></TablixMembers></TablixColumnHierarchy>
    <TablixRowHierarchy><TablixMembers>
      <TablixMember><KeepWithGroup>After</KeepWithGroup><RepeatOnNewPage>true</RepeatOnNewPage></TablixMember>
      <TablixMember><Group Name="${name}Detalle"/></TablixMember>
    </TablixMembers></TablixRowHierarchy>
    <DataSetName>${dataset}</DataSetName><NoRowsMessage>No hay datos disponibles para esta selección.</NoRowsMessage>
    <Top>${top}in</Top><Height>0.52in</Height><Width>${fullWidth}in</Width>
  </Tablix>`;
}

function dataSet(name, query, fields, parameter = false) {
  return `<DataSet Name="${name}"><Query><DataSourceName>SQLServer</DataSourceName>
    ${parameter ? '<QueryParameters><QueryParameter Name="@Tabla"><Value>=Parameters!Tabla.Value</Value></QueryParameter></QueryParameters>' : ''}
    <CommandText>${xml(query)}</CommandText><Timeout>30</Timeout></Query><Fields>
    ${Object.entries(fields).map(([field, type]) => `<Field Name="${field}"><DataField>${field}</DataField><rd:TypeName>System.${type}</rd:TypeName></Field>`).join('')}
    </Fields></DataSet>`;
}

export function createReport({ database, server, table = '' }) {
  if (!['conexionBM', 'econoBM'].includes(database)) throw new Error('Base de datos inválida.');
  if (!/^[a-z0-9_.-]+,\d{1,5}$/i.test(server)) throw new Error('Configura un servidor SQL válido.');
  const defaultTable = table
    ? '<Values><Value>' + xml(table.startsWith('=') ? '="' + table.replaceAll('"', '""') + '"' : table) + '</Value></Values>'
    : '<DataSetReference><DataSetName>PrimeraTabla</DataSetName><ValueField>Clave</ValueField></DataSetReference>';
  return `<?xml version="1.0" encoding="utf-8"?>
<Report xmlns="http://schemas.microsoft.com/sqlserver/reporting/2016/01/reportdefinition"
        xmlns:rd="http://schemas.microsoft.com/SQLServer/reporting/reportdesigner">
  <Description>Inventario y muestra de registros. Consulta SQL Server al ejecutar el informe.</Description>
  <AutoRefresh>30</AutoRefresh>
  <DataSources><DataSource Name="SQLServer"><ConnectionProperties><DataProvider>SQL</DataProvider>
    <ConnectString>${xml('Data Source=' + server + ';Initial Catalog=' + database + ';Encrypt=True;TrustServerCertificate=False')}</ConnectString>
  </ConnectionProperties></DataSource></DataSources>
  <DataSets>
    ${dataSet('Catalogo', catalog, {Esquema:'String', Tabla:'String', Clave:'String', Registros:'Int64'})}
    ${dataSet('PrimeraTabla', firstTable, {Clave:'String'})}
    ${dataSet('Registros', detail, {Fila:'Int64', Campo:'String', Valor:'String'}, true)}
  </DataSets>
  <ReportSections><ReportSection><Body><ReportItems>
    ${box('Titulo', `Informe de datos | ${database}`, {top:0, size:18, color:green, bold:true})}
    ${box('Consulta', '="Consulta: " &amp; Format(Globals!ExecutionTime, "dd/MM/yyyy HH:mm:ss")'.replace('&amp;', '&'), {top:0.39, size:10})}
    ${box('TitTablas', 'Tablas disponibles y volumen aproximado', {top:0.83, size:13, bold:true})}
    ${grid('Inventario', 'Catalogo', 1.21, ['Esquema', 'Tabla', 'Registros estimados'], ['=Fields!Esquema.Value', '=Fields!Tabla.Value', '=Fields!Registros.Value'], 2)}
    ${box('TitDetalle', '="Muestra de hasta 25 filas | " &amp; Parameters!Tabla.Label'.replace('&amp;', '&'), {top:1.93, size:13, bold:true})}
    ${grid('Muestra', 'Registros', 2.31, ['Fila', 'Campo', 'Valor'], ['=Fields!Fila.Value', '=Fields!Campo.Value', '=Fields!Valor.Value'], 0)}
  </ReportItems><Height>2.88in</Height><Style/></Body><Width>${fullWidth}in</Width><Page>
    <PageHeight>11.69in</PageHeight><PageWidth>8.27in</PageWidth>
    <LeftMargin>0.45in</LeftMargin><RightMargin>0.45in</RightMargin>
    <TopMargin>0.55in</TopMargin><BottomMargin>0.55in</BottomMargin><Style/>
  </Page></ReportSection></ReportSections>
  <ReportParameters><ReportParameter Name="Tabla"><DataType>String</DataType><DefaultValue>${defaultTable}</DefaultValue>
    <Prompt>Tabla para el detalle</Prompt><ValidValues><DataSetReference><DataSetName>Catalogo</DataSetName>
    <ValueField>Clave</ValueField><LabelField>Clave</LabelField></DataSetReference></ValidValues>
  </ReportParameter></ReportParameters>
  <Language>es-PE</Language>
</Report>
`;
}

function refreshOpenTable() {
  const table = document.querySelector('#tabla-registros');
  const status = document.querySelector('#tabla-estado');
  if (!table || !status) return;

  const url = new URL(location.href);
  if (url.searchParams.has('nuevo') || url.searchParams.has('editar')) {
    status.textContent = 'Actualización pausada mientras editas.';
    return;
  }

  url.searchParams.set('actualizar', '1');
  async function checkUpdates() {
    let sessionEnded = false;
    try {
      if (document.hidden || document.activeElement?.closest('#tabla-registros')) return;
      const response = await fetch(url, { cache: 'no-store', redirect: 'manual',
        signal: AbortSignal.timeout(12000) });
      if (response.type === 'opaqueredirect' || response.status === 401) {
        sessionEnded = true;
        status.textContent = 'La sesión terminó. Abre la página nuevamente para iniciar sesión.';
        return;
      }
      if (!response.ok) throw new Error('Respuesta inesperada.');
      const result = new DOMParser().parseFromString(await response.text(), 'text/html');
      const incoming = result.querySelector('#tabla-registros');
      const count = result.querySelector('#tabla-conteo');
      const current = document.querySelector('#tabla-registros');
      if (!incoming || !current || !count) throw new Error('Tabla no disponible.');
      if (document.hidden || document.activeElement?.closest('#tabla-registros')) return;

      if (current.innerHTML !== incoming.innerHTML) {
        const scrollArea = current.querySelector('.table-wrap');
        const position = scrollArea?.scrollLeft || 0;
        current.replaceWith(incoming);
        incoming.querySelector('.table-wrap')?.scrollTo(position, 0);
      }
      document.querySelector('#tabla-conteo').textContent = count.textContent;
      status.textContent = 'Actualizado a las ' + new Date().toLocaleTimeString('es-PE') + '.';
    } catch {
      status.textContent = 'Sin actualización. Se reintentará automáticamente.';
    } finally {
      if (!sessionEnded) setTimeout(checkUpdates, 15000);
    }
  }

  setTimeout(checkUpdates, 15000);
}

export const liveScript = '(' + refreshOpenTable.toString() + ')();';

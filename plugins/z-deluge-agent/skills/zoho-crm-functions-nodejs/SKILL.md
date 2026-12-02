---
name: zoho-crm-functions-nodejs
description: Writes, reviews, and debugs Zoho CRM Functions in Node.js (NodeJS 22): basicIO, ZRC, context.log, Standalone/Schedule/Button/Automation categories, draft/deploy, REST endpoints (crmAPIResponse), COQL via ZRC, CRM Files upload, Send Mail API, PDF generation without npm, credits and limits, production gotchas (zip upload, connection POST 400, FormData Buffer). Use for Node.js CRM functions, module.exports = async function (context, basicIO), require('zrc'), ZRC.get/post, basicIO.getParameter. / Escribe, revisa y depura Zoho CRM Functions en Node.js (NodeJS 22): basicIO, ZRC, context.log, categorías, draft/deploy, endpoints REST, COQL vía ZRC, Files, Send Mail, PDF sin npm, créditos, límites y gotchas de producción.
---

# Zoho CRM Functions — Node.js

## Language / Idioma

Reply in the user's language (English or Spanish). Code identifiers, API names, and Zoho product names stay in English.
Responde en el idioma del usuario (inglés o español). Identificadores de código, nombres de API y productos Zoho permanecen en inglés.

Canonical docs: `docs/en/` (English) · `docs/es/` (Español)

**Referencia completa:** `docs/en/functions/crm-functions-nodejs.md` · `docs/es/functions/crm-functions-nodejs.md`
**Deluge (comparación, tasks zoho.crm.\*):** skill `zoho-deluge-core` · **COQL:** skill `zoho-crm-coql` · **REST/OAuth:** skill `zoho-public-apis`

> Marcado ✅ = **probado en producción** (NodeJS 22, nov-2026). Lo no marcado viene de la documentación oficial y puede diferir.

---

## Modelo mental

- Serverless dentro de CRM. Lenguajes: Deluge, **Node.js**, Python, Java.
- En Node **no existen** `zoho.crm.*`, `invokeurl`, `invokeapi` ni `sendmail`. Todo pasa por:
  - **`basicIO`**: entrada (contexto inyectado, sin mapear argumentos) y salida (`basicIO.write`).
  - **`ZRC`** (`require('zrc')`): cliente HTTP para CRM, otras apps Zoho y APIs externas.
  - **`context`**: `context.log.INFO(...)` y `context.close()`.
- La función se asocia desde el **disparador** (Workflow, botón, Schedule…), no desde el editor.

## Esqueleto

```js
const { ZRC } = require('zrc');

module.exports = async function (context, basicIO) {
  try {
    const records = asData(basicIO.getParameter('records')) || [];
    const res = await ZRC.get('/crm/v8/Leads', { params: { fields: 'Last_Name', per_page: 5 } });
    basicIO.write(JSON.stringify(res.data));
  } catch (e) {
    context.log.SEVERE(errorTexto(e));
    basicIO.write('Error: ' + errorTexto(e));
  }
  context.close();
};

function asData(v) { if (typeof v === 'string') { try { return JSON.parse(v); } catch (e) { return v; } } return v; }
```

## Entrada (`basicIO.getParameter`)

| Parámetro | Contenido |
|---|---|
| `records` | Registros del disparador (API names) |
| `user` | ✅ Usuario con el que **Zoho ejecuta** la función (en la org probada: el super admin, no quien pulsa Execute) |
| `organization`, `variables` | Org y CRM Variables (sin llamada extra) |
| `request` | Solo REST: `method, headers, params, body, auth_type, file_content` |
| *(otros)* | ✅ Los parámetros de **Execute › Parámetros** llegan como `basicIO.getParameter('<key>')` |

✅ En un **Schedule** no llega ningún parámetro: la función debe tener **defaults** (fecha = ayer, modo normal…).

## Salida

| Categoría | Retorno |
|---|---|
| Automation / Schedule | void (side effects) |
| Button | String → modal |
| Standalone / REST | String, o `basicIO.write({ crmAPIResponse: { status_code, body: '<string>', 'content-type', headers } })` |
| Related List | JSON (Node) |

## ZRC

```js
await ZRC.get('/crm/v8/users', { params: { type: 'ActiveUsers', page: 1, per_page: 200 } });
await ZRC.post('/crm/v8/coql', { select_query: "select id, Name from Deals where Stage = 'Won' limit 200" });   // ✅
await ZRC.get('/products', { baseUrl: 'https://api.externa.com', params: { q: 'x' } });
```

- Sin `connection`, las llamadas a CRM van con auth automática **como el super admin** (scope `system`). ✅
- `RequestConfig`: `baseUrl, headers, params, connection, responseType, scope ('system'|'user')`.
- ⚠️ ✅ **ZRC + `connection` falla en cualquier POST con JSON** (`400 Bad Request` en HTML del proxy, también COQL). GET y multipart sí pasan. **No uses connection para POST JSON**; corre sin connection o delega ese POST a una función Deluge.

### Errores de ZRC (✅)
`e.message` solo dice "Request failed with status code 400". El JSON real de Zoho está en:
- `e.response._readableState.buffer` (stream) → `Buffer.concat(...).toString('utf8')`
- `e.error_response` (ConnectionError)

```js
function errorTexto(e) {
  try {
    const rs = e.response && e.response._readableState;
    if (rs && rs.buffer && rs.buffer.length)
      return e.message + ' ' + Buffer.concat(rs.buffer.map(b => Buffer.from(b.data || b))).toString('utf8');
  } catch (x) {}
  return (e.message || String(e)) + (e.error_response ? ' ' + e.error_response : '');
}
```

## Archivos y correo (✅ probado)

**Subir a CRM Files** (`POST /crm/v8/files`, multipart):
```js
const { ZRC, FormData } = require('zrc');
const form = new FormData();
form.append('file', contenidoString, 'reporte.pdf', 'application/pdf');   // ⚠️ string, NO Buffer
const r = await ZRC.post('/crm/v8/files', form);
const fileId = r.data.data[0].details.id;
```
⚠️ ✅ `FormData` de ZRC **serializa un `Buffer` como JSON** (`{"type":"Buffer","data":[...]}`) → archivo corrupto. Manda **string ASCII** (para binarios: genera el contenido 100% ASCII).

**Send Mail** (`POST /crm/v8/{Module}/{record_id}/actions/send_mail`):
```js
await ZRC.post('/crm/v8/Deals/' + id + '/actions/send_mail', { data: [{
  from: { user_name: 'Reportes', email: 'reportes@empresa.com' },
  to: [{ user_name: 'Ana', email: 'ana@empresa.com' }],
  subject: 'Reporte', content: '<p>Adjunto</p>', mail_format: 'html',
  org_email: true,                       // si el from es correo de organización
  attachments: [{ id: fileId }]
}]});
```
✅ `from` solo acepta correos permitidos **al usuario que ejecuta** (super admin). Error si no: `INVALID_DATA … $.data[0].from.email … check the allowed from address list`.
Solución: **correo de organización autenticado** (Setup › Canales › Correo › Correos de la organización) con **"Accesible para"** incluyendo al super admin, y `org_email: true`.

## PDF sin npm (✅)

Viable escribir el PDF a mano: Helvetica/Helvetica-Bold (fuentes estándar, no se incrustan), métricas AFM para alinear/recortar, texto con **escapes octales** (`\351` = é) para que todo sea ASCII, imágenes como XObject con `/Filter [/ASCIIHexDecode /FlateDecode]` y `zlib` nativo; logos monocromo = color sólido + `/SMask`. 10–30 KB por PDF. Motor base: `examples/pdf-ascii.js`.

## Crear, desplegar, programar

- ✅ Crear con **"Escribir código (desde cero)"** y pegar. **La carga por ZIP desde la UI falla siempre** ("Cargue un archivo zip válido"), incluso con el zip que descarga Zoho. Sin zip no hay `node_modules`: solo módulos nativos + `zrc`.
- Si se necesitan librerías: API `POST /crm/v8/settings/functions` (multipart `metadata` + `code`). `config.json` real: `{"router":[{"path":"/","action":"<Nombre>"}],"relationalStore":[],"connector":[],"name":"<Nombre>","orgdependencies":[],"type":0,"versioned_dependencies":{},"versioned_orgdependencies":{},"dependencies":[]}`.
- ✅ Guardar = **draft**. El Schedule/disparador ejecuta solo lo **desplegado** (Review And Deploy).
- ✅ La **categoría no se puede cambiar** (Standalone → Schedule = función nueva).
- ✅ Al pegar código en el editor: reemplazar **todo**, sin envolverlo en la plantilla `module.exports` que trae Zoho.

## Límites

| | Valor |
|---|---|
| Créditos Node | 1 crédito / 10 s de ejecución (Deluge: 1 por ejecución) |
| Timeout | Button/Related List/Validation/REST **10 s** · Automation **30 s** · Schedule **15 min** |
| Respuesta | 10 MB · 200,000 líneas ejecutadas |
| Solo Deluge | Llamar otra función inline, `sendmail`, References/Dependencies |
| Node no soporta | Signals, Validation Rule (API v8 runtime table) |

## Patrón recomendado para reportes programados

1. Parámetros opcionales con defaults (`fecha`=ayer, `modo`=normal) para probar con Execute.
2. Modos: `ver` (sin enviar), `prueba` (solo a un correo), `destinatarios` (lista sin enviar), normal.
3. Interruptor **piloto** en config (`soloA`) antes de ir a producción.
4. try/catch **por unidad** (sucursal, cliente…) para que un fallo no detenga el resto; resumen en `basicIO.write` y `context.log`.

---
name: zoho-crm-functions-nodejs
description: Writes, reviews, and debugs Zoho CRM Functions in Node.js (NodeJS 22): basicIO, ZRC, context.log, categories, draft/deploy, REST endpoints, COQL via ZRC, CRM Files, Send Mail, PDF generation without npm, credits, limits, and production gotchas.
---

# Zoho CRM Functions — Node.js

Full reference: `docs/en/functions/crm-functions-nodejs.md`
Related skills: `zoho-deluge-core` (Deluge comparison), `zoho-crm-coql`, `zoho-public-apis`.

> ✅ = **verified in production** (NodeJS 22, Nov 2026). Unmarked items come from the official docs and may differ.

## Mental model

- Serverless inside CRM. Languages: Deluge, **Node.js**, Python, Java.
- Node has **no** `zoho.crm.*`, `invokeurl`, `invokeapi` or `sendmail`. Everything goes through:
  - **`basicIO`**: input (context injected, no argument mapping) and output (`basicIO.write`).
  - **`ZRC`** (`require('zrc')`): HTTP client for CRM, other Zoho apps and external APIs.
  - **`context`**: `context.log.INFO(...)` and `context.close()`.
- Functions are associated from the **trigger** (Workflow, button, Schedule…), not from the editor.

## Skeleton

```js
const { ZRC } = require('zrc');

module.exports = async function (context, basicIO) {
  try {
    const records = asData(basicIO.getParameter('records')) || [];
    const res = await ZRC.get('/crm/v8/Leads', { params: { fields: 'Last_Name', per_page: 5 } });
    basicIO.write(JSON.stringify(res.data));
  } catch (e) {
    context.log.SEVERE(errorText(e));
    basicIO.write('Error: ' + errorText(e));
  }
  context.close();
};

function asData(v) { if (typeof v === 'string') { try { return JSON.parse(v); } catch (e) { return v; } } return v; }
```

## Input (`basicIO.getParameter`)

| Parameter | Content |
|---|---|
| `records` | Trigger records (API names) |
| `user` | ✅ The user Zoho **runs** the function as (in the tested org: the super admin, not whoever clicks Execute) |
| `organization`, `variables` | Org and CRM Variables (no extra call) |
| `request` | REST only: `method, headers, params, body, auth_type, file_content` |
| *(others)* | ✅ **Execute › Parameters** keys arrive as `basicIO.getParameter('<key>')` |

✅ A **Schedule** receives no parameters: the function needs **defaults** (date = yesterday, normal mode…).

## Output

| Category | Return |
|---|---|
| Automation / Schedule | void (side effects) |
| Button | String → modal |
| Standalone / REST | String, or `basicIO.write({ crmAPIResponse: { status_code, body: '<string>', 'content-type', headers } })` |
| Related List | JSON (Node) |

## ZRC

```js
await ZRC.get('/crm/v8/users', { params: { type: 'ActiveUsers', page: 1, per_page: 200 } });
await ZRC.post('/crm/v8/coql', { select_query: "select id, Name from Deals where Stage = 'Won' limit 200" });   // ✅
await ZRC.get('/products', { baseUrl: 'https://api.example.com', params: { q: 'x' } });
```

- Without `connection`, CRM calls are auto-authenticated **as the super admin** (`system` scope). ✅
- `RequestConfig`: `baseUrl, headers, params, connection, responseType, scope ('system'|'user')`.
- ⚠️ ✅ **ZRC + `connection` fails on any POST with a JSON body** (HTML `400 Bad Request` from the proxy, COQL included). GET and multipart work. **Don't use a connection for JSON POSTs**; run without it or delegate that POST to a Deluge function.

### ZRC errors (✅)
`e.message` only says "Request failed with status code 400". Zoho's JSON is in:
- `e.response._readableState.buffer` (stream) → `Buffer.concat(...).toString('utf8')`
- `e.error_response` (ConnectionError)

```js
function errorText(e) {
  try {
    const rs = e.response && e.response._readableState;
    if (rs && rs.buffer && rs.buffer.length)
      return e.message + ' ' + Buffer.concat(rs.buffer.map(b => Buffer.from(b.data || b))).toString('utf8');
  } catch (x) {}
  return (e.message || String(e)) + (e.error_response ? ' ' + e.error_response : '');
}
```

## Files and email (✅ verified)

**Upload to CRM Files** (`POST /crm/v8/files`, multipart):
```js
const { ZRC, FormData } = require('zrc');
const form = new FormData();
form.append('file', contentString, 'report.pdf', 'application/pdf');   // ⚠️ string, NOT Buffer
const r = await ZRC.post('/crm/v8/files', form);
const fileId = r.data.data[0].details.id;
```
⚠️ ✅ ZRC's `FormData` **serializes a `Buffer` as JSON** (`{"type":"Buffer","data":[...]}`) → corrupt file. Send an **ASCII string** (for binary formats, generate 100% ASCII content).

**Send Mail** (`POST /crm/v8/{Module}/{record_id}/actions/send_mail`):
```js
await ZRC.post('/crm/v8/Deals/' + id + '/actions/send_mail', { data: [{
  from: { user_name: 'Reports', email: 'reports@company.com' },
  to: [{ user_name: 'Ana', email: 'ana@company.com' }],
  subject: 'Report', content: '<p>Attached</p>', mail_format: 'html',
  org_email: true,                       // when "from" is an organization email
  attachments: [{ id: fileId }]
}]});
```
✅ `from` only accepts addresses allowed **for the executing user** (super admin). Otherwise: `INVALID_DATA … $.data[0].from.email … check the allowed from address list`.
Fix: an **authenticated organization email** (Setup › Channels › Email › Organization Emails) whose **"Accessible to"** includes the super admin, plus `org_email: true`.

## PDF without npm (✅)

Hand-writing the PDF works: Helvetica/Helvetica-Bold (standard fonts, not embedded), AFM metrics to align/truncate, **octal escapes** (`\351` = é) so everything is ASCII, images as XObjects with `/Filter [/ASCIIHexDecode /FlateDecode]` and native `zlib`; single-color logos = solid color + `/SMask`. 10–30 KB per PDF. Base engine: `examples/pdf-ascii.js`.

## Create, deploy, schedule

- ✅ Create with **"Write code (from scratch)"** and paste. **Zip upload from the UI always fails** ("upload a valid function zip"), even with the zip Zoho itself exports. No zip → no `node_modules`: native modules + `zrc` only.
- Libraries: API `POST /crm/v8/settings/functions` (multipart `metadata` + `code`). Real `config.json`: `{"router":[{"path":"/","action":"<Name>"}],"relationalStore":[],"connector":[],"name":"<Name>","orgdependencies":[],"type":0,"versioned_dependencies":{},"versioned_orgdependencies":{},"dependencies":[]}`.
- ✅ Save = **draft**. Schedules/triggers run only the **deployed** version (Review And Deploy).
- ✅ **Category can't be changed** (Standalone → Schedule = new function).
- ✅ When pasting code, replace **everything**; don't wrap it inside Zoho's `module.exports` template.

## Limits

| | Value |
|---|---|
| Node credits | 1 credit / 10 s of execution (Deluge: 1 per execution) |
| Timeout | Button/Related List/Validation/REST **10 s** · Automation **30 s** · Schedule **15 min** |
| Response | 10 MB · 200,000 executed lines |
| Deluge only | Inline calls to other functions, `sendmail`, References/Dependencies |
| Not supported in Node | Signals, Validation Rule (API v8 runtime table) |

## Recommended pattern for scheduled reports

1. Optional parameters with defaults (`fecha`=yesterday, `modo`=normal) to test via Execute.
2. Modes: `ver` (no send), `prueba` (single recipient), `destinatarios` (list only), normal.
3. A **pilot** switch in config (`soloA`) before going live.
4. try/catch **per unit** (branch, customer…) so one failure doesn't stop the rest; summary in `basicIO.write` and `context.log`.

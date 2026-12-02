# Zoho CRM Functions in Node.js — reference (capabilities and limits)

> Source: official Zoho CRM Functions docs (developer/docs/functions/*), reviewed Nov 2026, plus the ZRC reference (`language-guide/zrc.html`).
> ✅ = verified in production (NodeJS 22, Nov 2026). ⚠️ = the official docs contradict themselves; verify in your org.

---

## 0. Verified in production

| Topic | Real behavior |
|---|---|
| Runtime | The Create dialog offers **NodeJS 22** (and NodeJS 8). Standalone and Schedule work with Node. |
| Create via ZIP (UI) | **Always fails** ("upload a valid function zip"), even with the zip Zoho exports. Create "from scratch" and paste. |
| Category | **Cannot be changed** after creation (Standalone → Schedule = new function). |
| Draft / Deploy | Schedules/triggers run only the **deployed** version (Review And Deploy). |
| Execute parameters | Arrive via `basicIO.getParameter(name)`; a scheduled run gets none → code defaults. |
| Executing user | `basicIO.getParameter('user')` = the **super admin**, not whoever clicks Execute. |
| ZRC without connection | Works for COQL (`POST /crm/v8/coql`), GET records/users, `POST /crm/v8/files`, `send_mail`. Runs as the super admin. |
| ZRC **with connection** | GET reaches CRM, multipart (files) works, but **any JSON POST fails** with an HTML `400 Bad Request` from the proxy. |
| ZRC errors | Response body is in `e.response._readableState.buffer` (stream) or `e.error_response`; `e.message` only says "Request failed with status code 400". |
| ZRC `FormData` | A `Buffer` is serialized as JSON (`{"type":"Buffer","data":[...]}`) → corrupt file. Send an **ASCII string**. |
| Send Mail (`from`) | Only addresses allowed for the calling user (super admin). Use an **authenticated organization email** + `org_email: true`, with "Accessible to" including the super admin. |
| PDF without npm | Viable: hand-written vector PDF (Helvetica, WinAnsi with octal escapes, logo as image + SMask in ASCIIHex/Flate with native `zlib`). ~10–30 KB per PDF. |
| Cost | 1 credit / 10 s; a 10-branch daily report takes a few seconds → 1–2 credits/day. |

---

## 1. Mental model

- **Serverless inside CRM**: no infrastructure, isolated runtime per execution, possible cold start.
- Languages: **Deluge, Node.js, Python, Java**.
- Node/Python/Java have **no** `zoho.crm.*`, `invokeurl`, `invokeapi` or `sendmail`. Everything goes through:
  - **`basicIO`**: input (trigger context, injected automatically) and output (`basicIO.write`).
  - **`ZRC`** (Zoho Request Client): HTTP client for the CRM API, other Zoho apps and external APIs.
  - **`context`**: logging (`context.log.INFO(...)`) and `context.close()`.
- A function is **associated from the trigger** (Workflow, button, Blueprint…), not from the editor.
- The **category** (chosen at creation) decides which triggers it can attach to and its return type.

## 2. Node.js skeleton

```js
const { ZRC } = require('zrc');

module.exports = async function (context, basicIO) {
  try {
    const raw = basicIO.getParameter('records');
    const records = typeof raw === 'string' ? JSON.parse(raw) : (raw || []);
    const rec = records[0];
    context.log.INFO('Record: ' + (rec && rec.id));
    const res = await ZRC.get('/crm/v8/Leads/' + rec.id);
    basicIO.write(JSON.stringify(res.data));
  } catch (e) {
    context.log.SEVERE('Error: ' + (e && e.message));
    basicIO.write('Error: ' + (e && e.message));
  }
  context.close();
};
```

Java: `class X implements ZCFunction { runner(Context, BasicIO) }` · Python: `def runner(context, basicIO)`.

## 3. Input — `basicIO.getParameter(...)`

No declared arguments, no `${...}` merge-field mapping.

| Parameter | Type | Content |
|---|---|---|
| `records` | Array | Trigger records with API names. Workflow usually sends 1 |
| `user` | Object | `id, name/full_name, email, language, locale, time_zone, country, profile, role` |
| `organization` | Object | `id, company_name, domain, zgid, primary_email, country_code, time_zone, currency_symbol, iso_code` |
| `variables` | Array | CRM Variables (read without extra calls; updating requires ZRC + API) |
| `request` | Object | REST only: `method, headers, params, body` (raw string), `auth_type, file_content` |
| `module`, `related_module`, `related_records` | — | Context-dependent |

⚠️ The docs alternate between using the value directly and `JSON.parse(...)`. Parse defensively.

## 4. Output — `basicIO.write(...)`

| Category | Return |
|---|---|
| Automation (Workflow / Blueprint / Approval) | void, async — side effects only |
| Schedule | void |
| Button | String → modal |
| Standalone | String |
| Related List | JSON in Node (XML in Deluge) |
| Signals | Payload for the Signals API |
| Validation Rule | Map (not available for Node per the API runtime table) |

REST full control:
```js
basicIO.write({ crmAPIResponse: {
  status_code: 201,                         // Integer; a string → PATTERN_NOT_MATCHED
  body: JSON.stringify({ ok: true }),       // MUST be a string
  'content-type': 'application/json;charset=utf-8',
  headers: { 'X-Custom': '1' }
}});
```

## 5. ZRC

```js
const { ZRC, FormData } = require('zrc');
await ZRC.get('/crm/v8/Leads');
await ZRC.post('/crm/v8/Leads', { data: [{ Last_Name: 'Boyle' }] });
await ZRC.get('/crm/v8/Leads', { scope: 'user' });          // respects the user's permissions
await ZRC.get('/products', { baseUrl: 'https://api.example.com', params: { q: 'x' } });
```

- Methods: `get, post, put, patch, delete, head, options`.
- `RequestConfig`: `baseUrl, headers, params, connection, responseType (JSON|TEXT|STREAM|ARRAY_BUFFER|BUFFER), scope (system|user)`.
- Response: `status, headers, data`.
- Exceptions: `ApiError` (status ≥ 300), `ZrcValidationError`, `ZrcError`, `ConnectionError`.
- ⚠️ Docs say `ZRC.create(...)` in one page and `createInstance(...)` in another.
- ✅ See section 0 for the connection + JSON POST failure and the `FormData` Buffer issue.

## 6. Logging

`context.log.INFO / WARNING / SEVERE / FINE / FINER / FINEST / CONFIG / ALL`. Visible in the editor console and Glance › Logs. Failed runs appear in **Failures** and can be re-run.

## 7. Packaging, npm and deployment

- ✅ UI zip upload is broken (section 0). Without a zip there's no `node_modules`: native Node modules + `zrc` only.
- Libraries via API: `POST /crm/v8/settings/functions` (multipart `metadata` + `code`, zip ≤ 25 MB), `PUT .../{id_or_api_name}` to update (same zip filename). Zip layout from Zoho's own export:
  ```
  <Name>/<Name>.js
  <Name>/config.json
  <Name>/node_modules/
  ```
  `config.json`: `{"router":[{"path":"/","action":"<Name>"}],"relationalStore":[],"connector":[],"name":"<Name>","orgdependencies":[],"type":0,"versioned_dependencies":{},"versioned_orgdependencies":{},"dependencies":[]}`
- Download the generated code: `GET /crm/v8/settings/functions/{id}/code?version=draft` (from Deluge: plain `invokeurl` with a connection; `detailed:true` and `invokeapi` with `response-format` were rejected by the editor).
- **Draft / Deploy**: saving updates the draft; Review And Deploy publishes (last 30 revisions, per-file diff).
- **Testing**: Execute dialog (Parameters / Body tabs). No local debugger or runner.

## 8. Categories, triggers and Node support

| Trigger | Category | Return | Timeout | Node |
|---|---|---|---|---|
| Workflow Rule | Automation | void | 30 s | ✅ |
| Blueprint transition | Automation | void | 30 s | ✅ |
| Approval | Automation | void | 30 s | ✅ |
| Custom Button | Button | String (modal) | 10 s | ✅ |
| Schedule | Schedule | void | 15 min | ✅ verified |
| Related List | Related List | JSON | 10 s | per docs |
| Signals | Signals | Signal | — | ❌ (API runtime table) |
| Validation Rule | Validation Rule | Map | 10 s | ❌ (API runtime table) |
| REST endpoint | Standalone | HTTP | 10 s | ✅ |
| Widget / Client Script (`ZOHO.CRM.FUNCTIONS.execute`) | Standalone | String | 10 s | ✅ |
| Inline call to another function | — | — | — | ❌ Deluge only |

## 9. Limits and quotas

- Full access: Enterprise, CRM Plus, Ultimate, Zoho One. Standard/Professional: only via Extensions. Permission: **Manage Extensibility** (all-or-nothing).
- Credits (24 h rolling window): **Deluge 1 per execution · Node/Python/Java 1 per 10 s**.

| Edition | Credits | Max |
|---|---|---|
| Standard* | 5,000 + licenses × 200 | 15,000 |
| Professional* | 5,000 + licenses × 200 | 20,000 |
| Enterprise / Zoho One | 20,000 + licenses × 500 + add-ons | 400,000 |
| CRM Plus / Ultimate | 20,000 + licenses × 1,000 + add-ons | Unlimited (via support) |

- Per execution: response 10 MB, 200,000 executed lines; timeouts per section 8.
- REST endpoint calls count against the org's daily CRM API limit.

## 10. Security

- Functions run with **admin-level access** by default (ignore FLS and sharing). Filter what you return, especially from REST endpoints.
- `scope: 'user'` or a Connection make calls inherit that user's permissions.
- REST auth: **API Key** (`zapikey`, static, org-wide — regenerating invalidates every function) or **OAuth 2.0** (recommended).
- Audit Log records create/update/delete/execution. Develop in Sandbox; tags don't migrate.
- ⚠️ Data Center Migration doesn't support Node/Python/Java functions yet.

## 11. Node.js vs Deluge

**Node.js** when you need: heavier data transformation, async/parallel calls, multi-file code, existing JS logic, or binary output built by hand (e.g. PDFs).
**Deluge** when: plain CRM/Zoho CRUD (integration tasks are shorter), `sendmail`, inline function calls, Validation Rules, or when per-execution cost matters (Deluge = 1 credit flat).
**Hybrid**: Deluge orchestrates; Node exposed as a REST endpoint does the heavy work (Deluge can't call Node inline → `invokeurl` with OAuth).

## 12. Gaps in the official docs

1. Real runtime version (8.11 in the guide vs NodeJS 22 in the UI/API).
2. Whether `getParameter` returns a string or an object (parse defensively).
3. `ZRC.create` vs `ZRC.createInstance`.
4. JSON format for Related List returns in Node.
5. Whether `context.close()` is mandatory (Zoho's own template calls it).
6. How "executed lines" are counted in Node.

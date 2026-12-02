# Zoho CRM Functions en Node.js: referencia (alcances y limitantes)

> Fuente: documentación oficial de Zoho CRM Functions (developer/docs/functions/*), revisada el 2026-11-20.
> Incluye además la página de la referencia ZRC (`language-guide/zrc.html`), que es la API real para Node.js.
> Las secciones marcadas con ⚠️ son contradicciones dentro de la propia doc: confírmalas en tu org antes de confiar en ellas.

---

## 0. Confirmado en producción (nov-2026, NodeJS 22)

Aprendido construyendo un reporte programado (Schedule que genera un PDF por sucursal y lo envía por correo):

| Tema | Comportamiento real |
|---|---|
| Runtime | El diálogo ofrece **NodeJS 22** (y NodeJS 8). Standalone y Schedule funcionan con Node. |
| Crear con ZIP desde la UI | **Falla siempre** ("Cargue un archivo zip válido"), incluso con el zip que descarga Zoho. Crear "desde cero" y pegar el código. |
| Categoría | **No se puede cambiar** después de crear (Standalone → Schedule = función nueva). |
| Draft / Deploy | El Schedule ejecuta solo la versión **desplegada** (Review And Deploy). |
| Parámetros en Execute | Llegan por `basicIO.getParameter(nombre)`; en una corrida programada no hay parámetros → defaults del código. |
| Usuario que ejecuta | `basicIO.getParameter('user')` = el **super admin**, no quien pulsa Execute. |
| ZRC sin connection | Funciona para COQL (`POST /crm/v8/coql`), GET de registros/usuarios, `POST /crm/v8/files`, `send_mail`. Corre como el super admin. |
| ZRC **con connection** | GET llega a CRM, multipart (files) funciona, pero **cualquier POST con JSON falla** con `400 Bad Request` (HTML del proxy). No usar connection para POST JSON. |
| Errores de ZRC | El cuerpo de la respuesta viene en `e.response._readableState.buffer` (stream) o en `e.error_response`; `e.message` solo dice "Request failed with status code 400". |
| `FormData` de ZRC | Un `Buffer` se serializa como JSON (`{"type":"Buffer","data":[...]}`) → archivo corrupto. Pasar **string ASCII** (el PDF se genera 100% ASCII). |
| Send Mail (`from`) | Solo acepta correos permitidos al usuario que llama (super admin). Usar un **correo de organización autenticado** + `org_email: true`, con "Accesible para" incluyendo al super admin. |
| PDF sin npm | Viable: PDF vectorial a mano (Helvetica/Helvetica-Bold, WinAnsi con escapes octales, logo como imagen + SMask en ASCIIHex/Flate con `zlib` nativo). ~10–30 KB por PDF. |
| Costo | 1 crédito / 10 s; el corte de 10 sucursales ≈ pocos segundos → 1–2 créditos/día. |

---

## 1. Modelo mental

- Functions es **serverless dentro de CRM**: sin infraestructura y con un runtime aislado por ejecución. Puede tener *cold start*.
- Hay 4 lenguajes: **Deluge, Node.js, Python y Java**.
- En Node/Python/Java **no existen** `zoho.crm.*`, `invokeurl`, `invokeapi` ni `sendmail`. Todo pasa por:
  - **`basicIO`**: la entrada (contexto del disparador, que se inyecta solo) y la salida (`basicIO.write`).
  - **`ZRC`** (Zoho Request Client): el cliente HTTP para la API de CRM, otras apps Zoho y APIs externas.
  - **`context`**: logs (`context.log.INFO(...)`).
- La función **no se asocia desde el editor**. Se asocia desde la configuración del disparador (Workflow, botón, Blueprint, etc.).
- **Categoría** (se elige al crear): define a qué disparadores se puede asociar y qué tipo de valor devuelve.

---

## 2. Esqueleto de una función Node.js

```js
const { ZRC } = require('zrc');

module.exports = async function (context, basicIO) {
  try {
    // 1. Entrada (puede llegar como string JSON → parsear de forma defensiva)
    const raw = basicIO.getParameter("records");
    const records = typeof raw === "string" ? JSON.parse(raw) : (raw || []);
    const rec = records[0];

    context.log.INFO("Record: " + (rec && rec.id));

    // 2. Llamada a CRM (sin baseUrl ni connection: la auth y el DC se resuelven solos)
    const res = await ZRC.get("/crm/v8/Leads/" + rec.id);

    // 3. Salida
    basicIO.write(JSON.stringify(res.data));
  } catch (e) {
    context.log.SEVERE("Error: " + (e && e.message));
    basicIO.write("Error: " + (e && e.message));
  }
};
```

- Firma: `module.exports = async function (context, basicIO)`.
- Los samples llaman `context.close()` en algunos casos. No está documentado si es obligatorio. Úsalo si ves que la ejecución no termina.
- Equivalentes: Java usa `class X implements ZCFunction { runner(Context, BasicIO) }` y Python usa `def runner(context, basicIO)`.

---

## 3. Entrada: `basicIO.getParameter(...)`

No hay argumentos declarados ni mapeo con merge fields `${Deals.Deal Name}`: CRM inyecta el contexto automáticamente.

| Parámetro | Tipo | Contenido |
|---|---|---|
| `records` | Array | Registros del disparador, con API names (`id`, `Email`, `Owner {id,name}`…). Workflow normalmente trae 1 |
| `user` | Object | `id, name, email, language, locale, time_zone, country, profile{id,name}, role{id,name}` |
| `organization` | Object | `id, company_name, domain, zgid, primary_email, country_code, time_zone, currency_symbol, iso_code` |
| `variables` | Array | CRM Variables (`id, api_name, value, group, type`). Se leen sin llamada extra; para **actualizarlas** hay que usar ZRC contra la API |
| `request` | Object | Solo en REST: `method, headers, params, body` (string crudo), `auth_type, file_content` |
| `module`, `related_module`, `related_records` | — | Aparecen según el contexto (p. ej. Related List) |

⚠️ La doc es inconsistente: unos samples usan el valor directo y otros hacen `JSON.parse(...)`. **Parsea siempre de forma defensiva** (ver el esqueleto).

En REST, el `crmAPIRequest` de Deluge se reparte en Node así: `record` → `records`, `user_info` → `user` + `organization`, y el resto → `request`.

---

## 4. Salida: `basicIO.write(...)`

| Categoría | Qué devolver |
|---|---|
| Automation (Workflow / Blueprint / Approval / Circuits) | Nada útil: es **void** y asíncrona. Solo cuentan los efectos secundarios |
| Schedule | void |
| Button | String → se muestra en un **modal** |
| Standalone | String |
| Related List | **JSON** en Node/Python/Java (en Deluge es XML) ⚠️ no hay ejemplo del formato JSON |
| Signals | El payload que se envía a la Signals API |
| Validation Rule | Map (pasa o falla, con mensaje) ⚠️ sin ejemplo para Node |

### REST: control completo de la respuesta HTTP
```js
basicIO.write({
  crmAPIResponse: {
    status_code: 201,                       // Integer. Si es string → error PATTERN_NOT_MATCHED
    body: JSON.stringify({ ok: true }),     // DEBE ser string
    "content-type": "application/json;charset=utf-8",
    headers: { "X-Custom": "1" }            // default: Content-Disposition attachment;filename=response.json
  }
});
```
Si no usas `crmAPIResponse`, la respuesta es el valor escrito como texto plano, con status 200.

---

## 5. ZRC: el cliente HTTP

```js
const { ZRC, FormData } = require('zrc');

// CRM (auth y data center automáticos)
await ZRC.get("/crm/v8/Leads");
await ZRC.post("/crm/v8/Leads", { data: [{ Last_Name: "Boyle" }] });

// Como el usuario que dispara (respeta permisos y FLS). Default = 'system' (nivel admin)
await ZRC.get("/crm/v8/Leads", { scope: "user" });

// Otra app de Zoho o una API externa con Connection
await ZRC.get("/books/v3/invoices", { baseUrl: "https://www.zohoapis.com", connection: "zbooks" });

// Externa sin auth
await ZRC.get("/products", { baseUrl: "https://dummyjson.com", params: { q: "phone" } });
await ZRC.delete("/products/1", null, { baseUrl: "https://dummyjson.com" });

// Multipart / archivos
const form = new FormData();
form.append("file", "contenido", "test.txt", "text/plain");
await ZRC.post(url, form, { responseType: "JSON" });

// Cliente reutilizable  ⚠️ la doc dice ZRC.create(...) en un lugar y createInstance(...) en otro
const client = ZRC.create({ baseUrl: "https://api.ejemplo.com", headers: { "X-Key": "..." } });
```

- **Métodos:** `get, post, put, patch, delete, head, options`. Los estáticos reciben `(path, [body], config)`.
- **RequestConfig:** `baseUrl`, `headers`, `params`, `connection`, `responseType` (`JSON` por defecto, `TEXT`, `STREAM`, `ARRAY_BUFFER`, `BUFFER`), `scope` (`system` | `user`).
- **ZrcResponse:** `status`, `headers`, `data`.
- **Errores:** `ApiError` (status ≥ 300), `ZrcValidationError` (body o URL inválidos), `ZrcError` (setup o parseo), `ConnectionError` (auth de la Connection). En Node basta con un `try/catch` genérico.
- **Connection:** no hace falta para CRM; sí hace falta para otras apps Zoho o APIs externas con OAuth o API key. Se configura en Setup › Developer Hub › Connections.
- ⚠️ Los samples mezclan `/crm/v2/` y `/crm/v8/`. Usa **v8**.

---

## 6. Logs

```js
context.log.INFO("msg");   // también: WARNING, SEVERE, FINE, FINER, FINEST, CONFIG, ALL
```
Los logs aparecen en la consola del editor y en Glance › Logs. Los fallos se ven en el tab **Failures** (org-wide), y desde ahí se pueden **reejecutar** (también en bulk) sin volver a disparar el evento.

---

## 7. Empaquetado, npm y despliegue

> ✅ **Probado en la org (2026-11-23):** el diálogo *Crear función → Cargar código (ZIP)* rechaza con
> "Cargue un archivo zip válido de la función" **todo** zip, incluso el que genera Zoho (descargado vía
> API *Download Function Code*, copia en el zip descargado) y con nombres nunca usados.
> **Flujo adoptado:** crear desde la UI con "Escribir código (desde cero)" y pegar el código.
> Consecuencia: sin zip no hay `node_modules` → solo módulos nativos de Node + `zrc`.
> Alternativa si se necesitan librerías npm: API Create/Update Function (`POST/PUT /crm/v8/settings/functions`, multipart `metadata` + `code`).
>
> Estructura real del zip que genera Zoho: `<Nombre>/<Nombre>.js`, `<Nombre>/config.json`,
> `<Nombre>/node_modules/` (vacía); `config.json` con `"dependencies":[]`.

**Hay dos formas de crear la función:** el editor multi-archivo dentro de CRM, o subir un **ZIP**.

Estructura del ZIP para Node (✅ el diálogo rechazó la variante con carpeta dentro; se usa con los archivos en la raíz):
```
MiFuncion.zip
├── config.json   ← obligatorio, en la raíz
├── MiFuncion.js
└── node_modules/ ← librerías externas (opcional)
```

✅ **`config.json` real** (generado por el editor de Zoho con NodeJS 22, confirmado 2026-11-23):
```json
{"router":[{"path":"/","action":"MiFuncion"}],"relationalStore":[],"connector":[],
 "name":"MiFuncion","orgdependencies":[],"type":0,"versioned_dependencies":{},
 "versioned_orgdependencies":{},"dependencies":["zrc-js-0.0.1-beta.zip"]}
```
- `dependencies: ["zrc-js-0.0.1-beta.zip"]` es lo que hace disponible `require('zrc')`.
- La versión mínima tipo Java (`router` + `connector` + `name` + `type`) **no fue aceptada**.

✅ **Plantilla que genera el editor** (Node 22): usa `basicIO.getParameter(...)` directo (sin `JSON.parse`), `basicIO.write({...})` con un objeto, y termina con `context.close()`.
Reglas:
- El **nombre de la función, el nombre del zip y el archivo JS principal deben coincidir exactamente** (incluidas mayúsculas).
- Máximo **10 MB** por zip y **un zip por función**.
- ⚠️ **Las librerías externas solo se pueden añadir al CREAR la función** desde el zip. No se pueden añadir a una función ya existente: hay que recrearla.
- En macOS, excluye los archivos ocultos: `zip -r f.zip carpeta/ -x "*.DS_Store" -x "__MACOSX*" -x "*/._*"`.
- No hay `npm install` en el editor: las dependencias van en `node_modules` dentro del zip.
- La doc oficial no muestra el `config.json` de Node; el de arriba se tomó del editor de Zoho.

**Draft / Deploy:** guardar solo actualiza el **draft**; la versión productiva cambia hasta que haces **Review And Deploy**. Cada deploy crea una revisión (se guardan las últimas 30), con diff por archivo y "Use this revision". En Deluge, en cambio, cada guardado entra en producción directamente.

**Pruebas:** el botón **Execute** del IDE abre un diálogo con dos tabs: *Parameter* (clave/valor) y *Body* (body crudo para REST). La consola muestra el status, el tiempo, el valor de Return y los logs con enlace a la línea de código. **No hay debugger, breakpoints ni runner local** documentados. Para REST hay que probar con curl o Postman.

### Versión del runtime
- ✅ El diálogo *Crear función* ofrece **NodeJS 22** (confirmado en la org). Usarlo para funciones nuevas.
- La guía multi-lenguaje dice **"Node.js 8.11"** (probablemente el runtime legacy "NodeJS 8").
- El tab Functions muestra "NodeJS 8" como ejemplo, pero un ejemplo de Failures muestra **"Nodejs 22"**, y los samples oficiales usan `?.` (optional chaining, que requiere Node ≥ 14).
- **Recomendación:** antes de elegir librerías, crea una función de prueba con `context.log.INFO(process.version)`, y fija las versiones de las dependencias a lo que soporte ese runtime.

---

## 8. Categorías, disparadores y soporte de Node

| Disparador | Categoría | Retorno | Timeout | ¿Node? |
|---|---|---|---|---|
| Workflow Rule (Instant o Scheduled Action) | Automation | void (asíncrono) | 30 s | ✅ |
| Blueprint (transición) | Automation | void | 30 s | ✅ |
| Approval (approve / reject) | Automation | void | 30 s | ✅ |
| Custom Button | Button | String (modal) | **10 s** | ✅ |
| Schedule (hourly/daily/weekly/monthly/custom) | Schedule | void | **15 min** | ✅ |
| Related List | Related List | JSON (Node) | 10 s | ✅ según la doc ⚠️ sin ejemplo |
| Signals (webhook entrante) | Signals | Signal | — | ✅ según la doc (payload completo vía basicIO) |
| Validation Rule | Validation Rule | Map | 10 s | ⚠️ no está documentado para Node |
| REST endpoint | Standalone | HTTP (`crmAPIResponse`) | 10 s | ✅ |
| Widget / Client Script (`ZOHO.CRM.FUNCTIONS.execute`) | Standalone | String | 10 s | ✅ |
| Llamar a otra Standalone "inline" | — | — | — | ❌ **solo Deluge** |

> ✅ El quickstart dice que Standalone es "solo Deluge", pero en la org el diálogo *Crear función* **sí permite Node.js + Independiente (Standalone)**.

---

## 9. Límites y cuotas

### Disponibilidad
- Acceso completo en: Enterprise, CRM Plus, Ultimate y Zoho One.
- En Standard y Professional: solo a través de **Extensions**.
- Permiso necesario: **Manage Extensibility** (es todo o nada).

### Créditos (diarios, en ventana rodante de 24 h)
| | Deluge | **Node / Python / Java** |
|---|---|---|
| Costo | 1 crédito por ejecución | **1 crédito por cada 10 s de ejecución** |

| Edición | Créditos | Máximo |
|---|---|---|
| Standard* | 5,000 + licencias × 200 | 15,000 |
| Professional* | 5,000 + licencias × 200 | 20,000 |
| Enterprise / Zoho One | 20,000 + licencias × 500 + add-ons | 400,000 |
| CRM Plus / Ultimate | 20,000 + licencias × 1,000 + add-ons | Ilimitado (con soporte) |

### Límites por ejecución
| Límite | Valor |
|---|---|
| Tamaño de la respuesta | 10 MB |
| Líneas ejecutadas | 200,000 (las líneas que corren realmente, incluidos los loops) ⚠️ no está claro cómo se cuentan en Node |
| Timeout Button / Related List / Validation / REST | **10 s** |
| Timeout Automation | **30 s** |
| Timeout Schedule | **15 min** |
| Zip | 10 MB |

### Otras cuotas
- Las llamadas a endpoints REST de funciones **cuentan contra el límite diario de la API de CRM** de la org. Si te pegas al límite, reintenta con backoff exponencial.
- Las cuotas de tareas Deluge (sendmail 50k/día, invokeUrl 5M/día, SMS 1M/día) aplican a Deluge. Para Node no está documentado si ZRC entra en el mismo conteo.

---

## 10. Seguridad

- **Por defecto, la función corre con acceso de admin:** ignora FLS y sharing y puede leer campos ocultos (salario, SSN…). **Filtra tú lo que devuelvas**, sobre todo en REST.
- Para respetar los permisos del usuario, usa `scope: "user"` en ZRC o una Connection: así las llamadas heredan los scopes de quien autorizó.
- **Autenticación de los endpoints REST:**
  - **API Key** (`zapikey` en la URL): es estática y no expira. La clave es **única para toda la org**, así que **regenerarla invalida TODAS las funciones**.
  - **OAuth 2.0** (`Authorization: Zoho-oauthtoken ...`): es la opción recomendada para producción.
  - Se activan y desactivan de forma independiente desde Glance › Overview › REST API.
  - URL: `https://www.zohoapis.com/crm/v8/functions/{api_name}/actions/execute?auth_type=apikey&zapikey=...`
- **Audit Log** (Setup › Security Control): registra create, update, delete y las ejecuciones.
- **Sandbox:** desarrolla ahí y despliega a producción. Los **tags no migran** del sandbox a producción.
- ⚠️ **Data Center Migration NO soporta funciones Node/Python/Java** (por ahora).

---

## 11. Cuándo Node.js vs Deluge

**Usa Node.js cuando:**
- Necesites librerías de npm (crypto, parseo de XML/CSV, PDFs, SDKs de terceros, validación compleja).
- Tengas lógica pesada de transformación de datos, async o paralelismo (`Promise.all` con ZRC).
- Quieras código multi-archivo y versionado con diff, o reutilizar código JS que ya tienes.

**Quédate en Deluge cuando:**
- La lógica sea CRUD de CRM o de otras apps Zoho (las integration tasks son más cortas).
- Necesites `sendmail`, llamar a otra función inline, o References/Dependencies en Glance.
- Importe el **costo**: Deluge cuesta 1 crédito por ejecución, y en Node una función de 25 s cuesta 3.
- Sea Validation Rule, o Standalone si tu org no lo permite para Node.

**Patrón híbrido recomendado:** Deluge para orquestar (workflow, botón) y Node.js expuesto como endpoint REST para el procesamiento pesado. Como Deluge no puede llamar a Node "inline", lo invoca vía `invokeurl` al endpoint con OAuth.

---

## 12. Huecos de la documentación (validar en la org)
1. La versión real del runtime de Node (8.11 vs 22).
2. El formato de `config.json` para Node.
3. Si `getParameter` devuelve un string o un objeto.
4. `ZRC.create` vs `ZRC.createInstance`.
5. Si se permite Standalone con Node.
6. El formato JSON del retorno en Related List y Validation Rule para Node.
7. Si `context.close()` es obligatorio.
8. Si las llamadas ZRC cuentan contra alguna cuota diaria.
9. Cómo se cuentan las "líneas ejecutadas" en Node.

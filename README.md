# dd-splunk-lab

Laboratorio local que demuestra dos metodos para reenviar senales de seguridad de Datadog Cloud SIEM (severidad critica y alta) a Splunk via HEC.

| Componente | Puerto | Descripcion |
|------------|--------|-------------|
| Mock Splunk HEC | 8088 | Endpoint HEC simulado que recibe y registra eventos |
| Opcion A — Poller | — | Consulta la API de Datadog con el SDK oficial, reenvia a HEC |
| Opcion B — Workflow Simulator | — | Simula el payload que enviaria un Workflow de Datadog a HEC |

## Quickstart (3 comandos)

```bash
cd dd-splunk-lab
npm install
node src/test.js
```

Eso levanta un HEC mock en un puerto aleatorio, corre el poller con fixtures locales (sin tocar la API de Datadog), el workflow simulator, y valida que todo llego. No necesitas claves ni conexion.

## Requisitos previos

- **Node.js** v20 o superior
- **Claves de Datadog** (solo para usar la Opcion A contra la API real):
  - `DD_API_KEY` — clave de API
  - `DD_APP_KEY` — clave de aplicacion (necesita scope `security_monitoring_signals_read`)

## Instalacion

```bash
cd dd-splunk-lab
cp .env.example .env
npm install
```

Si vas a usar la Opcion A con Datadog real, edita `.env` y llena `DD_API_KEY` y `DD_APP_KEY`.

## 1. Mock Splunk HEC (mock-hec.js)

Simula el endpoint HTTP Event Collector de Splunk.

```bash
node src/mock-hec.js
```

Salida esperada:

```
[HEC] Mock Splunk HEC listening on http://localhost:8088
[HEC] Token: test-token-123
```

Endpoints:

| Metodo | Ruta | Descripcion |
|--------|------|-------------|
| POST | `/services/collector/event` | Ingesta de un evento (valida `Authorization: Splunk <token>`) |
| POST | `/services/collector` | Ingesta por lotes NDJSON (un JSON por linea) |
| GET | `/events` | Ver todos los eventos recibidos |
| DELETE | `/events` | Limpiar el registro de eventos |

**Importante:** El header de autenticacion es `Authorization: Splunk <token>`, NO `Bearer`. Esto es el error mas comun de integracion.

## 2. Opcion A — Poller (poller.js)

Usa el SDK oficial `@datadog/datadog-api-client` para consultar la API v2 de Security Monitoring.

### Ejecucion manual

```bash
node src/poller.js
```

El script:

1. Lee el cursor de `.state.json` (si no existe, usa los ultimos 5 min)
2. Llama a `searchSecurityMonitoringSignals` con filtro:
   ```
   status:open AND (severity:critical OR severity:high)
   ```
3. Transforma cada senal al formato HEC de Splunk
4. POSTea a `SPLUNK_HEC_URL/services/collector/event` con header `Splunk <token>`
5. Si **todas** las senales se enviaron, actualiza `.state.json`

### Modo dry run (sin API de Datadog)

```bash
DD_DRY_RUN=true node src/poller.js
```

Carga senales desde `fixtures/sample-signals.json` en lugar de llamar a Datadog.

### Ejecucion con cron (cada 2 minutos)

```cron
*/2 * * * * cd /ruta/a/dd-splunk-lab && /usr/local/bin/node src/poller.js >> /tmp/dd-poller.log 2>&1
```

### Manejo de errores

| Codigo HTTP | Comportamiento |
|-------------|----------------|
| 403 | Registra error de permisos y sale con codigo 1 |
| 429 | Registra advertencia de rate limit y sale con codigo 1 |
| Otro | Registra el mensaje con contexto y sale con codigo 1 |

### .state.json

El archivo guarda el timestamp de la ultima senal procesada:

```json
{
  "lastTimestamp": "2026-04-27T10:35:42.001Z"
}
```

Para resetear y reprocesar senales, borra el archivo:

```bash
rm .state.json
```

## 3. Opcion B — Workflow de Datadog

La Opcion B tiene dos partes: un **simulador** para pruebas offline y una **guia** para configurar el Workflow real.

### Parte B1: Simulador (workflow-simulator.js)

Construye un payload identico al que enviaria un Workflow de Datadog con la accion HTTP y lo envia directamente al HEC mock.

```bash
node src/workflow-simulator.js
```

Sirve para validar que el formato del evento es correcto antes de tocar el Workflow real.

### Parte B2: Configurar el Workflow real en Datadog

**Paso 1 — Levantar el HEC mock:**

```bash
node src/mock-hec.js
```

**Paso 2 — Exponerlo a internet:**

```bash
ngrok http 8088
```

Copia la URL HTTPS que te da ngrok (ej: `https://abc123.ngrok.io`).

**Paso 3 — Crear el Workflow en Datadog:**

1. Ve a **Service Management > Workflow Automation > New Workflow**
2. Agrega un trigger: **Security Signal**
3. Agrega un paso: **HTTP** con esta configuracion:
   - Metodo: `POST`
   - URL: `https://<tu-url-ngrok>/services/collector/event`
   - Headers:
     ```
     Authorization: Splunk test-token-123
     Content-Type: application/json
     ```
   - Body:
     ```json
     {
       "time": {{ Source.timestamp }},
       "host": "datadog",
       "source": "datadog:cloud-siem",
       "sourcetype": "datadog:security:signal",
       "event": {
         "signal_id": "{{ Source.id }}",
         "title": "{{ Source.message }}",
         "severity": "{{ Source.severity }}",
         "rule_id": "{{ Source.attributes.workflow.rule.id }}",
         "rule_name": "{{ Source.attributes.workflow.rule.name }}",
         "tags": {{ Source.tags }},
         "url": "https://app.datadoghq.com/security/signals/{{ Source.id }}"
       }
     }
     ```
4. Guarda y **publica** el Workflow

**Paso 4 — Crear la regla de notificacion:**

1. Ve a **Cloud SIEM > Notification Rules > New Rule**
2. Filtro: `severity:(critical OR high)`
3. En el campo Notify agrega: `@workflow-<nombre-de-tu-workflow>`
4. Guarda la regla

**Paso 5 — Verificar:**

Espera a que se genere una senal (o dispara una de prueba) y revisa los logs del mock HEC.

## 4. Test harness (test.js)

Corre **completamente offline** — no necesita API de Datadog ni Splunk real.

```bash
node src/test.js
```

El test:

1. Levanta un mock HEC en un **puerto aleatorio**
2. Envia una senal critica via workflow simulator
3. Corre el poller en modo dry run (3 senales del fixture)
4. Verifica que el HEC rechaza auth con `Bearer` (debe ser `Splunk`)
5. Consulta `GET /events` y valida: 4 eventos, severidad correcta, sourcetype correcto
6. Imprime resumen con colores (pass/fail)

### Salida esperada

```
========================================
  dd-splunk-lab — Integration Tests
========================================

--- Option B: Workflow Simulator ---
  PASS Workflow simulator sends critical signal — code=0

--- Option A: Poller (dry run) ---
  PASS Poller forwards all 3 fixture signals — 3/3

--- Auth Validation ---
  PASS HEC rejects Bearer auth — 401 returned

--- HEC Event Verification ---
  PASS HEC received >= 4 events — count=4
  PASS All events have critical or high severity — critical, critical, high, critical
  PASS All events have correct sourcetype — datadog:security:signal

========================================
  Resumen: 6 passed, 0 failed
========================================
```

## Formato del evento en Splunk

Ambas opciones generan el mismo schema HEC:

```json
{
  "time": 1745749800,
  "host": "datadog",
  "source": "datadog:cloud-siem",
  "sourcetype": "datadog:security:signal",
  "event": {
    "signal_id": "signal-crit-001",
    "title": "Impossible Travel: admin@corp.io logged in from US and RU within 5 minutes",
    "severity": "critical",
    "rule_id": "rule-abc-001",
    "rule_name": "Impossible Travel Activity",
    "tags": ["security:attack", "env:production", "source:cloudtrail"],
    "url": "https://app.datadoghq.com/security/signals/signal-crit-001",
    "raw_attributes": { "..." }
  }
}
```

## Estructura del proyecto

```
dd-splunk-lab/
  src/
    mock-hec.js            — servidor HEC simulado
    poller.js              — Opcion A: polling con SDK de Datadog
    workflow-simulator.js  — Opcion B: simulador de Workflow
    test.js                — test harness (offline)
  fixtures/
    sample-signals.json    — 3 senales de ejemplo (schema real de la API v2)
  evidencia/
    01-senales-cloud-siem.png
    02-workflow-datadog.png
    03-ejecuciones-workflow.png
  resultados-senales-siem-a-splunk.txt  — senales reales recibidas en HEC
  .env.example
  .gitignore
  package.json
  README.md
```

## Arquitectura

```
┌──────────────────────┐          ┌───────────────────────┐
│  Datadog Cloud SIEM  │          │   Mock Splunk HEC     │
│  (Security Signals)  │          │   :8088               │
└────────┬─────────────┘          └───────────▲───────────┘
         │                                    │
   ┌─────┴──────┐                             │
   │            │                             │
   ▼            ▼                             │
Opcion A     Opcion B                         │
Poller       Workflow HTTP Action              │
(cron)       (Datadog Automation)              │
   │            │                             │
   └────────────┴──── POST /services/ ────────┘
                      collector/event
                      Auth: Splunk <token>
```

## Comparativa

| | Opcion A — Poller | Opcion B — Workflow |
|---|---|---|
| Latencia | Hasta el intervalo de polling (ej. 2 min) | Casi en tiempo real |
| Config en Datadog | Solo API keys | Workflow + Notification Rule |
| Red | Solo conexiones salientes | Requiere endpoint con ingreso publico |
| Deduplicacion | Incorporada via cursor en `.state.json` | Depende del dedup del trigger |
| Dependencias | SDK de Datadog + cron | ngrok/tunel + Workflow Automation |
| Complejidad | Cron job simple | Mas pasos de configuracion |

## Evidencia — Prueba con senales reales (2026-04-27)

Se generaron logs de CloudTrail simulando actividad maliciosa (AMI hecha publica, EBS snapshot publico, uso de access key expuesta). Cloud SIEM detecto 4 senales (1 critical + 3 high) y el Workflow las reenvio automaticamente al mock HEC.

### Senales detectadas en Cloud SIEM

4 senales generadas: 1 CRITICAL (clave expuesta) y 3 HIGH (AMI publica, exfiltracion AMI, EBS snapshot publico).

![Senales en Cloud SIEM](evidencia/01-senales-cloud-siem.png)

### Workflow de Datadog

Flujo automatico: trigger de seguridad → transformacion JS → POST HTTP al HEC de Splunk.

![Workflow en Datadog](evidencia/02-workflow-datadog.png)

### Ejecuciones del Workflow

4 ejecuciones exitosas (verde) correspondientes a cada senal detectada. Se observa el payload de la senal CRITICAL en el panel Source.

![Ejecuciones del Workflow](evidencia/03-ejecuciones-workflow.png)

### Notification Rule

Regla configurada para disparar el Workflow automaticamente cuando Cloud SIEM genera una senal de tipo Log Detection con severidad HIGH o CRITICAL. En el panel derecho se ven las 4 senales que hicieron match.

![Notification Rule](evidencia/04-notification-rule.png)

### Resultado

Los 4 eventos fueron recibidos por el mock HEC con el formato correcto (`source: datadog:cloud-siem`, `sourcetype: datadog:security:signal`). Ver detalle completo en [`resultados-senales-siem-a-splunk.txt`](resultados-senales-siem-a-splunk.txt).

## Troubleshooting

| Problema | Causa probable | Solucion |
|----------|---------------|----------|
| `401 from HEC` | Header de auth incorrecto | Debe ser `Splunk <token>`, NO `Bearer <token>` |
| Lista de senales vacia | Filtro o rango de tiempo incorrecto | Revisa la query, verifica que haya senales open con severidad critical/high en el rango |
| Poller da 403 | API key sin permisos | Verifica que `DD_APP_KEY` tenga scope `security_monitoring_signals_read` |
| Poller da 429 | Rate limit de Datadog | Aumenta `POLL_INTERVAL_SEC`, reduce `page.limit` |
| Workflow no dispara | Regla de notificacion mal configurada | El Workflow debe estar **publicado** y el notify debe usar `@workflow-<nombre>` |
| Workflow dispara pero HEC no recibe | URL de ngrok expirada o tunel caido | Verifica que ngrok sigue corriendo y la URL es la correcta |

# Despliegue en Render (plan gratuito) — prueba de campo

Todo se crea con un solo Blueprint (`render.yaml` en la raíz de este repo):

| Recurso | Nombre | Qué es |
|---|---|---|
| API | `senal-api` | NestJS, servicio web gratuito (se duerme a los 15 min sin tráfico) |
| App web | `senal-app` | Build de Vite, sitio estático (no se duerme) |
| Base de datos | `senal-db` | Postgres gratuito, 1 GB |
| Redis | `senal-redis` | Key Value gratuito, 25 MB, sin persistencia |

Tiempo estimado: 30–40 minutos.

---

## 0. Antes de empezar

- Haz commit y push a `main` de los dos repos (`se-al-back` y `se-al-front`): Render despliega desde GitHub.
- Ten a mano tu `.env` local del backend: de ahí salen las claves de VAPID, Resend, Anthropic y Cloudinary.
- Elige un **PIN de 6 a 8 dígitos** para las cuentas iniciales (no `123456` ni dígitos repetidos). Lo llamaremos `SEED_PIN`.

## 1. Crear el Blueprint

1. En Render: **New → Blueprint**, conecta GitHub y elige **`se-al-back`**.
   Render debe tener acceso también a **`se-al-front`** (la app web se compila desde ese repo). Si no aparece, en GitHub → Settings → Applications → Render, da acceso a ambos repos.
2. Render lee `render.yaml` y pide los valores marcados como secretos. Llénalos así:

| Variable | Valor |
|---|---|
| `FRONTEND_URL` | `https://senal-app.onrender.com` (sin `/` final) |
| `MAGIC_LINK_BASE_URL` | igual que `FRONTEND_URL` |
| `WEBAUTHN_ORIGIN` | igual que `FRONTEND_URL` |
| `WEBAUTHN_RP_ID` | `senal-app.onrender.com` (sin `https://`) |
| `VITE_API_URL` (app web) | `https://senal-api.onrender.com/api` |
| `VITE_VAPID_PUBLIC_KEY` (app web) | el mismo valor de `VAPID_PUBLIC_KEY` |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_EMAIL` | copiar de tu `.env` |
| `RESEND_API_KEY`, `RESEND_FROM` | copiar de tu `.env` |
| `ANTHROPIC_API_KEY` | copiar de tu `.env` |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | copiar de tu `.env` |

   `JWT_SECRET` se genera solo. `DATABASE_URL` y `REDIS_URL` se conectan solos.

3. **Apply**. El primer despliegue tarda unos minutos. La API aplica las migraciones al arrancar.

> Si `senal-api` o `senal-app` ya existen en Render, la URL pública tendrá un sufijo (ej. `senal-api-x7k2.onrender.com`).
> Mira la URL real de cada servicio en su página y corrige `FRONTEND_URL`, `MAGIC_LINK_BASE_URL`, `WEBAUTHN_ORIGIN`, `WEBAUTHN_RP_ID` (en la API) y `VITE_API_URL` (en la app web).
> `VITE_API_URL` se usa al compilar: después de cambiarla, **Manual Deploy → Deploy latest commit** en `senal-app`.

## 2. Comprobar que la API está viva

Abre en el navegador:

- `https://senal-api.onrender.com/api/status/health` → `{"status":"ok","ip":"..."}`
- `https://senal-api.onrender.com/api/status/ping` → `{"status":"ok","db":"ok","redis":"ok",...}`

### Verificar la IP real (importante para los límites de intentos)

Desde el celular **con datos móviles**, abre `/api/status/health` y compara `ip` con la IP que muestra <https://ifconfig.me>:

- Coinciden → listo. El valor correcto en Render es `TRUST_PROXY_HOPS=3` (Cloudflare + balanceador + proxy interno).
- `ip` es una IP interna (`10.…`) o de Cloudflare (`104.…`, `172.64.…`) → sube `TRUST_PROXY_HOPS` en uno, guarda, espera el redespliegue y vuelve a comprobar.

Si se deja mal, todos los trabajadores comparten "la misma IP" y un par de intentos fallidos podría bloquear el ingreso de todos.

## 3. Cargar los datos iniciales (seed)

El plan gratuito no tiene consola, así que el seed se ejecuta **desde tu computador** contra la base de Render:

1. En Render → `senal-db` → **Connect** → copia la **External Database URL**.
2. En la carpeta `se-al-back`:

   ```bash
   DATABASE_URL="<External Database URL>" NODE_ENV=production SEED_PIN=<tu PIN> npm run seed
   ```

El seed crea:

| Cédula | Usuario | Rol | PIN |
|---|---|---|---|
| 1000000000 | Super Admin | SUPER_ADMIN | `SEED_PIN` |
| 1000000001 | Admin Demo | ADMIN | `SEED_PIN` |
| 1000000002 | Juan Pérez | OPERATOR | `SEED_PIN` |
| 1000000003 | María García | OPERATOR | sin PIN |

Además: organización "Kairos Demo", obras Norte y Sur, el permiso de alturas, 7 plantillas de la biblioteca, listas maestras y festivos 2026.

Con `NODE_ENV=production` el seed rechaza el PIN `1234` antes de escribir nada.

## 4. Dejar lista la organización piloto

1. Entra a `https://senal-app.onrender.com` con **1000000000** y el `SEED_PIN` → panel superadmin.
2. En la organización: cambia el nombre, el plan y los límites (usuarios / sedes).
3. Sal y entra como **1000000001** (admin):
   - **Usuarios**: edita tu nombre y cédula reales; desactiva a Juan Pérez y María García.
   - **Ubicaciones**: crea las obras reales (o edita Norte/Sur).
   - **Usuarios → Crear usuario** por cada trabajador. Al crearlo aparece un **enlace de activación**: envíalo al trabajador (WhatsApp). Con ese enlace crea su PIN o registra su huella. El enlace vale 7 días y es de un solo uso.
   - **Asistencia → Configuración**: activa el módulo.

> Los administradores de **otras** organizaciones solo pueden entrar con Google (enlace mágico). Para la prueba de campo, usa la organización del seed.

## 5. UptimeRobot (que la API no se duerma)

1. <https://uptimerobot.com> → **New monitor**.
2. Tipo **HTTP(s)**; URL: `https://senal-api.onrender.com/api/status/ping`.
3. Intervalo: **10 minutos** (el plan gratis permite desde 5; Render la duerme a los 15).
4. Activa la alerta por correo.

`/api/status/ping` consulta la base de datos y Redis: si algo falla responde **503** y UptimeRobot avisa. Acepta GET y HEAD.

## 6. Prueba rápida antes de salir a campo

Desde un celular:

1. Abre el enlace de activación de un trabajador → crea el PIN.
2. Elige la obra → llena y envía el permiso de alturas → firma.
3. **Asistencia** → Registrar entrada.
4. Como admin, abre el envío y descarga el PDF.

---

## Límites del plan gratuito que debes conocer

- **La base de datos gratis VENCE a los 30 días** de creada. Luego hay 14 días de gracia y después Render la **borra con todos los datos**. Antes del día 30, en `senal-db` cambia a un plan pago (el más básico basta), o perderás la información de la prueba.
- Sin copias de seguridad en el plan gratis. Para respaldar: `pg_dump "<External Database URL>" > respaldo.sql`.
- 750 horas de servicio al mes por cuenta: alcanzan para **una** API encendida todo el mes. No tengas otro servicio web gratuito en la misma cuenta.
- Si la API se dormía y llega una petición, tarda ~1 minuto en responder. Con UptimeRobot no debería pasar.
- Redis gratis se vacía al reiniciarse: no se pierden datos, solo se reinician los contadores de intentos y la caché. Los flags vienen de `FEATURE_FLAGS_ON`.
- Render puede reiniciar el servicio en cualquier momento; las sesiones siguen válidas.

## Opcional

- **Login con Google para administradores**: configura `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` y `GOOGLE_CALLBACK_URL=https://senal-api.onrender.com/api/auth/google/callback` (guía: `docs/setup/oauth-google.md`) y agrega `oauth_google` a `FEATURE_FLAGS_ON`.
- **Correos de invitación**: el dominio de `RESEND_FROM` debe estar verificado en Resend.
- **Dominio propio**: Render → Settings → Custom Domains. Luego actualiza las URLs del paso 1 y redespliega la app web.

## Si algo falla

| Síntoma | Causa probable |
|---|---|
| La app web dice error de conexión / CORS en consola | `FRONTEND_URL` no coincide exactamente con la URL de la app, o `VITE_API_URL` apunta mal (redesplegar app web) |
| La API no arranca: "JWT_SECRET debe tener al menos 32 caracteres" | Se cambió `JWT_SECRET` a mano por uno corto |
| La API no arranca: falta una variable (`VAPID_...`, `CLOUDINARY_...`, `ANTHROPIC_...`) | Falta completar esa variable en Environment |
| El build de la API falla con "nest: not found" | Se cambió el Build Command: debe incluir `npm ci --include=dev` |
| Huella / Face ID no funciona | `WEBAUTHN_RP_ID` o `WEBAUTHN_ORIGIN` no coinciden con la URL de la app web |
| UptimeRobot marca caído con 503 | Base de datos o Redis no responden: revisar `senal-db` / `senal-redis` en Render |

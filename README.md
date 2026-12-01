# Publicar LRPD en Vercel

1. Extrae el ZIP y sube el contenido de esta carpeta a un repositorio privado de GitHub. El archivo `package.json` debe quedar en la raíz.
2. En Vercel abre **Add New → Project**, importa el repositorio y selecciona **Express**. Usa Node.js 24.x y conserva los comandos de instalación y compilación predeterminados.
3. Adjunta el proyecto a una red con acceso autorizado al SQL Server o configura un servidor SQL accesible desde Vercel. Conserva las bases `conexionBM` y `econoBM` y sus permisos. La IP actual es privada. Para mantenerlo en la red actual se necesita una ruta privada entre Vercel y esa red, gestionada con el administrador. Secure Compute con VPN o peering es una opción de Vercel Enterprise.
4. Crea una base de datos Upstash Redis para las sesiones y configura las variables siguientes en Vercel antes de desplegar. Usa un Redis distinto para Preview si necesitas aislarlo de Producción.

| Variable | Valor |
| --- | --- |
| `SQL_HOST` | IP o nombre alcanzable desde Vercel. Usa `172.26.35.19` únicamente después de configurar la ruta privada. |
| `SQL_PORT` | `1433`, o el puerto TCP asignado al servidor. |
| `UPSTASH_REDIS_REST_URL` | URL HTTPS de la API REST de Upstash. |
| `UPSTASH_REDIS_REST_TOKEN` | Token REST con permisos de escritura. |
| `SESSION_SECRET` | Secreto aleatorio de al menos 32 bytes para firmar cookies. |
| `SESSION_ENCRYPTION_KEY` | Clave diferente, de 32 bytes representados por 64 caracteres hexadecimales, para cifrar los datos de sesión guardados en Redis. |
| `APP_HOSTS` | Dominios adicionales permitidos, separados por comas y sin `https://` ni barras. Incluye el dominio principal si es diferente del dominio específico de cada despliegue. |
| `SQL_CA_PEM` | Certificado CA en formato PEM si SQL Server usa una CA privada diferente a la incluida. |
| `SQL_TLS_SERVER_NAME` | Nombre presente en el certificado si difiere de `SQL_HOST`. |

Genera por separado los dos valores de sesión ejecutando dos veces:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

5. Despliega primero en Preview con las variables y la ruta configuradas para ese entorno. Abre la página, inicia sesión con tu usuario de SQL Server y comprueba que aparecen las tablas de ambas bases. Las credenciales de SQL se introducen en el formulario de inicio de sesión.

- [Express en Vercel](https://vercel.com/docs/frameworks/backend/express)
- [Conectividad privada en Vercel](https://vercel.com/kb/guide/hosting-backend-apis)

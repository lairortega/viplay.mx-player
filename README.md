# Viplay — Smart TV Player (`viplay.mx-player`)

Reproductor ligero para Smart TV del ecosistema **Viplay**, desarrollado 100% en HTML5, CSS3 y JavaScript Vanilla (sin frameworks ni dependencias pesadas).

## Funcionalidades principales
* Compatible con Tizen, webOS, Android TV y navegadores genéricos.
* Vinculación transparente de 6 dígitos con `device_fingerprint` persistente (`localStorage` + `IndexedDB`).
* Double buffering de video (máximo 2 nodos `<video>` reutilizables por zona) y caché offline (`Cache API` + `Blob URLs`).
* Tiempo real con Pusher Presence Channels (y fallback por polling), cintillo informativo PRO, detección anticlonación, `MutationObserver` para zonas publicitarias `is_system_ad: true` y modo Debug oculto (`↑ ↑ ↓ ↓ Enter`).

## Desarrollo Local

Sirve la raíz del repositorio con cualquier servidor estático:

```bash
npx --yes serve -l 5174 .
# Disponible en http://127.0.0.1:5174
# Puedes pasar ?api=http://127.0.0.1:8080/api para apuntar a otra instancia de viplay.mx-api
```

## Despliegue en Producción (cPanel / Estáticos)

Sube los 3 archivos estáticos (`index.html`, `styles.css`, `player.js`) a `public_html/player` (o a la raíz del subdominio del reproductor) y ajusta `window.SC_API_BASE` en `index.html` para apuntar a la URL de `viplay.mx-api`.

## Contenedor (Podman / Docker)

```bash
podman build -t viplay-player -f Containerfile .
podman run -d --name viplay-player -p 5174:5174 viplay-player
```


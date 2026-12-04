# Library Sprint

Juego endless runner para navegador en un solo archivo: `index.html` (Canvas + Web Audio, sin dependencias ni recursos externos).

Corres por el pasillo de una biblioteca para alcanzar a los alumnos que están comiendo o haciendo ruido. Cuando atrapas a uno, deja de comer o se calla. Chocar con una estantería, una pila de libros o un letrero de silencio termina la partida.

## Jugar

Abre `index.html` en cualquier navegador moderno, o entra en la página publicada:

https://cbaswp.github.io/library-sprint/

| Acción | Teclado | Táctil / ratón |
| --- | --- | --- |
| Cambiar de carril | ← → (o A / D) | swipe horizontal |
| Saltar | Espacio, ↑ o W | swipe hacia arriba |
| Deslizarse | ↓ o S | swipe hacia abajo |
| Silenciar | M | botón de la esquina |
| Reiniciar | R | toque o Espacio tras chocar |
| Pausa | P o Esc | — |

- **Puntos**: la distancia recorrida en metros. La mejor marca se guarda en el navegador.
- **Alumnos capturados**: contador de la esquina superior izquierda.
- **Tiempo**: reloj de la carrera; se detiene al pausar.

## Estructura

- `index.html`: el juego completo (lógica, dibujo y sonido).
- `tests/run.js`: suite de pruebas con Playwright y Chromium (190 comprobaciones).
- `tests/shots.js`: capturas de pantalla para revisión visual.
- `tests/embed.html`: página de prueba con el juego incrustado en iframes.
- `tests/last-run.log`: registro de la última ejecución de las pruebas.
- `.github/workflows/pages.yml`: publicación en GitHub Pages.

## Pruebas

Requieren Node.js y Playwright con Chromium:

    npm i -g playwright
    node tests/run.js            # suite completa (unos 3,5 minutos)
    node tests/run.js standalone # solo la parte independiente
    node tests/run.js embedded   # solo la parte de iframes
    node tests/shots.js          # capturas en tests/shots/

Si Chromium no está en `/usr/local/bin/chromium`, indica la ruta con la variable `CHROME`.

## Notas

- La interfaz del juego está en inglés.
- Los alumnos solo aparecen en carriles con la ruta despejada.

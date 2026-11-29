# Cocina Caótica 🍳

Juego cooperativo de cocina **online** (HTML5 + Phaser 3 + Node.js/WebSocket).
Hasta 4 chefs por sala; quien entra después mira como espectador.

## Jugar en tu compu

```bash
npm install
npm start          # abre http://localhost:3000
```
Al abrir la página se crea una sala y la barra muestra el link (`?sala=abc123`).
Quien abre ese link entra a la misma cocina.

## Quién juega y quién mira

- **El servidor** asigna los chefs (Rojo, Azul, Verde, Amarillo) por orden de llegada. Nadie elige su chef desde el navegador, así que **un chef nunca tiene dos dueños**.
- A partir del 5º (o del 3º con `MAX_PLAYERS=2`) entran como **espectadores**: ven todo, pero sus teclas se ignoran en el servidor.
- Si un jugador se va, su chef queda quieto en la cocina **con lo que tenía en la mano** y se le guarda el lugar **8 s** (por si recargó la página).
  Después pasa al espectador que llegó primero.
- "Dejar de jugar" libera tu chef al instante; "Quiero jugar" te pone en la fila.
- Dos pestañas del mismo navegador nunca comparten chef.

## Controles

| Tecla | Acción |
|---|---|
| WASD / Flechas | moverse (si hay algo delante, el chef gira sin moverse) |
| Espacio | agarrar / soltar / combinar: suelo, mesada, tabla, cajón, hornalla, estante, fregadero, entrega, basura |
| E (mantener) | cortar en la tabla o lavar en el fregadero |

## Tests

```bash
npm test           # 29 tests: cada interacción, salas/espectadores, servidor real
npm run test:e2e   # navegadores reales (necesita: npm i -D playwright && npx playwright install chromium)
```
Incluye un *fuzz test*: 4 chefs al azar durante 20.000 ticks por nivel comprobando
que nunca se pierde un plato ni una sartén y que dos chefs nunca ocupan la misma casilla.

## Subirlo a internet gratis (Render)

Render tiene plan gratuito y soporta WebSockets.

1. **Subir el código a GitHub**: crea un repositorio nuevo (puede ser privado) y sube esta carpeta
   (sin `node_modules`; el `.gitignore` ya la excluye).
2. Entra a <https://render.com> e inicia sesión con tu cuenta de GitHub.
3. **New +** → **Web Service** → elige tu repositorio.
4. Completa:
   - **Language/Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** Free
   - (Opcional) en **Environment** agrega `MAX_PLAYERS` = `2` si quieres solo 2 jugadores por sala.
5. **Create Web Service**. En 1–3 minutos te da una dirección tipo `https://cocina-caotica.onrender.com`.
6. Abre esa dirección: se crea tu sala. Copia el link con el botón **Copiar** y mándaselo a tu amigo.

Cada vez que subas cambios a GitHub, Render vuelve a publicar solo.

**Ojo con el plan gratis:** si nadie entra en 15 minutos el servidor "se duerme" y la primera visita tarda ~1 minuto en despertar.
Las partidas viven en memoria: si el servidor se reinicia, las salas empiezan de cero.

Alternativas que también sirven (mismos comandos `npm install` / `npm start`): Railway, Fly.io, Koyeb.
No sirven hostings solo estáticos (GitHub Pages, Netlify) porque el juego necesita el servidor Node.

## Estructura

```
server/game.js    lógica pura del juego (fuente de verdad)
server/room.js    salas, asignación de chefs, espectadores, reservas
server/index.js   HTTP + WebSocket, bucle a 20 ticks/s
server/levels.js  mapas y recetas
public/           cliente Phaser (solo dibuja y envía teclas)
test/  e2e/       pruebas
```

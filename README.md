# mcp-abasto

Servidor MCP (stdio) para buscar productos y armar un carrito en [abastovirtual.com](https://www.abastovirtual.com).

No confirma ni paga pedidos. Arma el carrito como invitado y devuelve un link
(`/carrito?c=CODIGO`). El usuario abre ese link en su navegador y ahí elige dirección y turno, y paga.

## Tools

| Tool | Qué hace |
|---|---|
| `search_products` | Busca por texto en todas las categorías. Devuelve `product_id`, formatos (`format_id`, nombre, contenido, precio). |
| `list_categories` | Lista las categorías (slug, nombre, cantidad). |
| `browse_category` | Lista paginada de los productos de una categoría. |
| `get_cart` | Muestra los ítems, el subtotal, el envío y el link. |
| `set_cart_items` | Fija la cantidad **absoluta** de uno o más ítems. `quantity: 0` quita el ítem. |
| `remove_cart_item` | Quita un ítem. |
| `clear_cart` | Vacía el carrito. |
| `get_cart_link` | Devuelve el link para abrir el carrito en el navegador. |
| `load_shared_cart` | Carga un carrito a partir de un link `/carrito?c=…`. |
| `login_start` | Envía un código de 6 dígitos a tu email. |
| `login_verify` | Verifica el código e inicia la sesión. |
| `whoami` | Dice si hay sesión iniciada y con qué cuenta. |
| `logout` | Borra la sesión guardada. |
| `list_orders` | Lista tus pedidos anteriores con sus productos (requiere login). |
| `get_order` | Muestra el detalle de un pedido (requiere login). |

### Login

El login usa el mismo código por email que pide el checkout del sitio: le pasás tu email a
`login_start`, te llega un código y se lo das a `login_verify`. No se usan contraseñas, y el login
con Auth0 / Google del sitio no se automatiza. Las herramientas de pedidos solo leen: no hay
herramientas para confirmar, cancelar ni repetir pedidos.

**Ojo:** después del login, `~/.mcp-abasto/session.json` guarda una cookie de sesión que da acceso a
tu cuenta. El archivo se crea con permisos `600`. Con `logout` se borra.

La cantidad se cuenta en unidades del formato elegido. Por ejemplo, 2 × "Kilogramo" = 2 kg y 1 × "Caja" (18 kg) = 18 kg.

## Instalación

```bash
npm install
```

### Claude Code

```bash
claude mcp add abasto -- node /Users/joarobles/productos/mcp-abasto/src/index.js
```

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "abasto": {
      "command": "node",
      "args": ["/Users/joarobles/productos/mcp-abasto/src/index.js"]
    }
  }
}
```

## Configuración (variables de entorno opcionales)

- `ABASTO_SESSION_FILE`: dónde se guardan las cookies de sesión, para que el carrito siga después de reiniciar el servidor. Por defecto es `~/.mcp-abasto/session.json`.
- `ABASTO_BASE_URL`: por defecto `https://www.abastovirtual.com`.

## Cómo funciona (endpoints del sitio)

El sitio está hecho en Laravel + Inertia. Las rutas salen de la tabla de Ziggy que viene en el bundle JS.

- `GET /api/products?search=…&page=…`: búsqueda.
- `GET /api/products?category=…&page=…&per_page=…`: productos de una categoría.
- `GET /productos/verduleria` con `X-Inertia: true`: props de la página, de donde sale la lista de categorías.
- `GET /api/cart`: carrito de la sesión. Además emite las cookies `laravel_session` y `XSRF-TOKEN`.
- `POST /api/cart/item` con `{id, format_id, quantity}` o `{items:[…]}`: fija cantidades. Requiere el header `X-XSRF-TOKEN`. Devuelve un `cart_share`.
- `POST /api/cart/share`: marca el carrito como compartido.
- `GET /carrito?c=CODIGO`: carga ese carrito en la sesión de quien abre el link.
- `POST /api/checkout/otp/send` `{email}` / `POST /api/checkout/otp/verify` `{email, otp}`: login con código.
- `GET /compras?page=…` y `GET /compras/{id}` con `X-Inertia: true`: pedidos (`props.orders`, `props.order`).

Cada cambio en el carrito genera un código de link nuevo. Cada link es una foto del carrito en ese momento, así que hay que pedirlo después del último cambio.

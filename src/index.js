#!/usr/bin/env node
// Servidor MCP (stdio) para buscar productos y armar un carrito en abastovirtual.com.
// No confirma ni paga pedidos: entrega un link al carrito para que el usuario
// termine la compra en el navegador.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { AbastoClient } from "./client.js";

const client = new AbastoClient();

function formatProduct(p) {
  return {
    product_id: p.id,
    title: p.title.trim(),
    category: p.category_name,
    url: `${client.baseUrl}/producto/${p.slug}`,
    formats: (p.formats ?? []).map((f) => ({
      format_id: f.id,
      name: f.name,
      content: f.content_description,
      price: f.discounted_price ?? f.price,
      ...(f.discounted_price != null && f.discounted_price < f.price ? { list_price: f.price } : {}),
      default: f.is_default || undefined,
      wholesale: f.is_wholesale || undefined,
    })),
    ...(p.warnings?.length ? { warnings: p.warnings } : {}),
  };
}

function formatCart(cart) {
  const items = cart.items.map((i) => ({
    product_id: i.id,
    format_id: i.format_id,
    title: i.title.trim(),
    format: i.format_name,
    content: i.format_content,
    quantity: i.quantity,
    unit_price: i.price,
    total: i.total,
  }));
  return {
    items,
    subtotal: cart.total,
    discount: cart.discountAmount || undefined,
    delivery_price: cart.deliveryPrice,
    min_order: cart.minOrder || undefined,
    next_shipping_tier: cart.nextShippingTier ?? undefined,
    cart_url: cart.cartShare ? `${client.baseUrl}/carrito?c=${cart.cartShare}` : undefined,
  };
}

const json = (obj) => ({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: "text", text: String(e?.message ?? e) }] });
const wrap = (fn) => async (args) => {
  try {
    return await fn(args);
  } catch (e) {
    return fail(e);
  }
};

const server = new McpServer({ name: "abasto-virtual", version: "1.0.0" });

server.registerTool(
  "search_products",
  {
    title: "Buscar productos",
    description:
      "Busca productos en Abasto Virtual (Córdoba) por texto, en todas las categorías. " +
      "Devuelve cada producto con sus formatos (kilo, unidad, atado, cajón…), precio en ARS y los " +
      "product_id/format_id necesarios para agregarlo al carrito.",
    inputSchema: {
      query: z.string().min(2).describe("Texto a buscar, ej. 'banana', 'tomate perita'"),
      page: z.number().int().min(1).default(1),
    },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ query, page }) => {
    const r = await client.searchProducts({ query, page });
    return json({
      total: r.total,
      has_more: r.hasMore,
      products: r.products.map(formatProduct),
      related_products: (r.relatedProducts ?? []).map(formatProduct),
      unavailable_matches: (r.unavailableMatches ?? []).map((p) => p.title ?? p),
    });
  }),
);

server.registerTool(
  "list_categories",
  {
    title: "Listar categorías",
    description: "Lista las categorías de productos (slug, nombre y cantidad de productos).",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  wrap(async () => {
    const cats = await client.getCategories();
    return json(cats.map((c) => ({ slug: c.slug, name: c.name, product_count: c.product_count })));
  }),
);

server.registerTool(
  "browse_category",
  {
    title: "Ver productos de una categoría",
    description: "Lista los productos de una categoría (paginado). Usar el slug de list_categories.",
    inputSchema: {
      category: z.string().describe("Slug de la categoría, ej. 'verduleria', 'Almacen'"),
      page: z.number().int().min(1).default(1),
      per_page: z.number().int().min(1).max(50).default(30),
    },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ category, page, per_page }) => {
    const r = await client.listCategoryProducts({ category, page, perPage: per_page });
    return json({ page, has_more: r.hasMore, products: r.products.map(formatProduct) });
  }),
);

server.registerTool(
  "get_cart",
  {
    title: "Ver carrito",
    description: "Muestra el carrito actual: ítems, cantidades, subtotal, envío y link al carrito.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  wrap(async () => json(formatCart(await client.getCart()))),
);

const itemSchema = z.object({
  product_id: z.number().int().describe("product_id de search_products"),
  format_id: z.number().int().describe("format_id del formato elegido"),
  quantity: z
    .number()
    .min(0)
    .describe("Cantidad de unidades de ese formato (cantidad final, no incremento). 0 lo quita."),
});

server.registerTool(
  "set_cart_items",
  {
    title: "Agregar / modificar ítems del carrito",
    description:
      "Fija la cantidad de uno o más productos en el carrito. La cantidad es absoluta: si el ítem ya " +
      "estaba, se reemplaza. quantity=0 lo quita. Ej: 2 × 'Kilogramo' de banana = 2 kg. " +
      "Devuelve el carrito actualizado.",
    inputSchema: { items: z.array(itemSchema).min(1) },
  },
  wrap(async ({ items }) => {
    await client.setItems(items);
    return json(formatCart(await client.getCart()));
  }),
);

server.registerTool(
  "remove_cart_item",
  {
    title: "Quitar ítem del carrito",
    description: "Quita un producto/formato del carrito.",
    inputSchema: { product_id: z.number().int(), format_id: z.number().int() },
    annotations: { destructiveHint: true },
  },
  wrap(async ({ product_id, format_id }) => {
    await client.setItems([{ product_id, format_id, quantity: 0 }]);
    return json(formatCart(await client.getCart()));
  }),
);

server.registerTool(
  "clear_cart",
  {
    title: "Vaciar carrito",
    description: "Quita todos los ítems del carrito.",
    inputSchema: {},
    annotations: { destructiveHint: true },
  },
  wrap(async () => json(formatCart(await client.clearCart()))),
);

server.registerTool(
  "get_cart_link",
  {
    title: "Link para finalizar la compra",
    description:
      "Devuelve un link a abastovirtual.com/carrito que carga este carrito en el navegador del usuario, " +
      "para que revise, elija dirección/turno y confirme el pedido él mismo. El link es una foto del " +
      "carrito en ese momento: pedirlo después del último cambio.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  wrap(async () => {
    const url = await client.getShareUrl();
    return json(url ? { cart_url: url } : { error: "El carrito está vacío; agregá productos primero." });
  }),
);

server.registerTool(
  "load_shared_cart",
  {
    title: "Cargar un carrito compartido",
    description:
      "Carga en esta sesión un carrito compartido a partir de su link (…/carrito?c=CODIGO) o código.",
    inputSchema: { link_or_code: z.string() },
  },
  wrap(async ({ link_or_code }) => {
    const m = link_or_code.match(/[?&]c=([A-Za-z0-9]+)/);
    const code = m ? m[1] : link_or_code.trim();
    const cart = formatCart(await client.loadSharedCart(code));
    // El cartShare de la sesión puede quedar viejo tras cargar; el link válido es el que se cargó.
    return json({ ...cart, cart_url: `${client.baseUrl}/carrito?c=${code}` });
  }),
);

// ---- Login y pedidos ----

const publicUser = (u) =>
  u ? { name: [u.name, u.last_name ?? u.lastname].filter(Boolean).join(" ") || undefined, email: u.email } : null;

server.registerTool(
  "login_start",
  {
    title: "Iniciar sesión (paso 1)",
    description:
      "Pide a Abasto Virtual que envíe un código de verificación de 6 dígitos al email del usuario. " +
      "Usar solo con el email que el usuario dio. Después pedirle el código y llamar a login_verify.",
    inputSchema: { email: z.string().email() },
  },
  wrap(async ({ email }) => {
    const r = await client.sendLoginCode(email);
    if (r.success === false) throw new Error(r.message ?? "No se pudo enviar el código");
    return json({ sent: true, message: r.message ?? "Código enviado. Pedile al usuario el código de 6 dígitos." });
  }),
);

server.registerTool(
  "login_verify",
  {
    title: "Iniciar sesión (paso 2)",
    description: "Verifica el código de 6 dígitos que recibió el usuario por email e inicia la sesión.",
    inputSchema: { email: z.string().email(), code: z.string().regex(/^\d{6}$/, "Debe tener 6 dígitos") },
  },
  wrap(async ({ email, code }) => {
    const r = await client.verifyLoginCode(email, code);
    if (!r.success) throw new Error(r.message ?? "Código inválido");
    // Confirmar que la sesión realmente da acceso a la cuenta (no solo al checkout).
    let props = null;
    try {
      props = await client.getOrdersPage();
    } catch (e) {
      if (e?.name !== "NotLoggedInError") throw e;
    }
    return json({
      logged_in: Boolean(props?.auth?.user),
      user: publicUser(props?.auth?.user ?? r.user),
      ...(props?.cartConflict ? { cart_conflict: props.cartConflict } : {}),
      ...(props ? {} : { warning: "El código se verificó pero el sitio no dio acceso a 'Mis compras' con esta sesión." }),
    });
  }),
);

server.registerTool(
  "whoami",
  {
    title: "Usuario actual",
    description: "Indica si hay sesión iniciada y con qué cuenta.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  wrap(async () => {
    const u = await client.whoami();
    return json(u ? { logged_in: true, user: publicUser(u) } : { logged_in: false });
  }),
);

server.registerTool(
  "logout",
  {
    title: "Cerrar sesión",
    description: "Borra la sesión guardada (cookies) de este servidor. El carrito actual se pierde salvo por su link.",
    inputSchema: {},
    annotations: { destructiveHint: true },
  },
  wrap(async () => {
    client.resetSession();
    return json({ logged_in: false });
  }),
);

const num = (v) => (v == null || v === "" ? undefined : Number(v));

// Ítems de pedido: { id (línea del pedido), product_name, quantity, price, total?, format_name? }.
// No traen product_id/format_id: para volver a comprar algo, buscarlo con search_products.
function summarizeOrderItem(p) {
  return {
    name: (p.product_name ?? p.title ?? p.name ?? "").trim() || undefined,
    format: p.format_name,
    quantity: num(p.quantity),
    price: num(p.price),
    total: num(p.total),
  };
}

function summarizeOrder(o) {
  return {
    id: o.id,
    number: o.formatted_number,
    status: o.status_name ?? o.status,
    created_at: o.created_at,
    delivery: o.human_friendly_delivery_date ?? o.delivery_date,
    total: num(o.total),
    products_count: o.products_count ?? o.products?.length,
    products: Array.isArray(o.products) ? o.products.map(summarizeOrderItem) : undefined,
  };
}

server.registerTool(
  "list_orders",
  {
    title: "Mis pedidos",
    description:
      "Lista los pedidos anteriores del usuario logueado (paginado, 20 por página, del más nuevo al más " +
      "viejo), con sus productos. Sin fechas trae todo el historial. Los productos vienen por nombre: para " +
      "volver a agregarlos al carrito, buscarlos con search_products. Requiere login.",
    inputSchema: {
      page: z.number().int().min(1).default(1),
      date_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD (default: todo el historial)"),
      date_to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD (default: hoy)"),
    },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ page, date_from, date_to }) => {
    // El sitio espera dd/mm/aaaa y, sin filtros, solo muestra los últimos 3 meses.
    const toSite = (iso) => iso.split("-").reverse().join("/");
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Cordoba" });
    const props = await client.getOrdersPage({
      page,
      dateFrom: toSite(date_from ?? "2015-01-01"),
      dateTo: toSite(date_to ?? today),
    });
    const orders = props.orders ?? {};
    return json({
      total: orders.total,
      page: orders.current_page ?? page,
      last_page: orders.last_page,
      filters: props.filters,
      orders: (orders.data ?? []).map(summarizeOrder),
    });
  }),
);

server.registerTool(
  "get_order",
  {
    title: "Detalle de un pedido",
    description: "Muestra el detalle completo de uno de los pedidos del usuario (id de list_orders). Requiere login.",
    inputSchema: { order_id: z.union([z.number().int(), z.string()]) },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ order_id }) => {
    const o = await client.getOrder(order_id);
    if (!o) throw new Error("Pedido no encontrado");
    return json({
      ...summarizeOrder(o),
      subtotal: num(o.subtotal),
      payment_method: o.payment_method_name,
      delivery_cost: num(o.delivery_cost),
      discounts: o.discounts,
      surcharges: o.surcharges,
      address: o.address,
      time: o.time,
      comment: o.comment,
      status_history: o.status_history,
    });
  }),
);

await server.connect(new StdioServerTransport());

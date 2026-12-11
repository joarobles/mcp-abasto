// Cliente HTTP mínimo para abastovirtual.com (Laravel + Inertia).
// Mantiene las cookies de sesión (laravel_session, XSRF-TOKEN) para que el
// carrito de invitado persista entre llamadas, y opcionalmente en disco.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const BASE_URL = process.env.ABASTO_BASE_URL ?? "https://www.abastovirtual.com";
const SESSION_FILE =
  process.env.ABASTO_SESSION_FILE ?? path.join(os.homedir(), ".mcp-abasto", "session.json");

export class NotLoggedInError extends Error {
  constructor() {
    super("No hay sesión iniciada en Abasto Virtual. Usá login_start con tu email y después login_verify con el código.");
    this.name = "NotLoggedInError";
  }
}

const INERTIA_HEADERS = { "X-Inertia": "true", Accept: "text/html, application/xhtml+xml" };

export class AbastoClient {
  constructor({ baseUrl = BASE_URL, sessionFile = SESSION_FILE } = {}) {
    this.baseUrl = baseUrl;
    this.sessionFile = sessionFile;
    this.cookies = new Map();
    this.cartShare = null;
    this.#load();
  }

  #load() {
    if (!this.sessionFile) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.sessionFile, "utf8"));
      this.cookies = new Map(Object.entries(data.cookies ?? {}));
      this.cartShare = data.cartShare ?? null;
    } catch {
      // sin sesión previa
    }
  }

  #save() {
    if (!this.sessionFile) return;
    try {
      fs.mkdirSync(path.dirname(this.sessionFile), { recursive: true });
      fs.writeFileSync(
        this.sessionFile,
        JSON.stringify({ cookies: Object.fromEntries(this.cookies), cartShare: this.cartShare }),
        { mode: 0o600 },
      );
    } catch {
      // no es crítico
    }
  }

  #storeCookies(res) {
    const setCookies = res.headers.getSetCookie?.() ?? [];
    for (const sc of setCookies) {
      const [pair] = sc.split(";");
      const idx = pair.indexOf("=");
      if (idx < 0) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      if (/max-age=0|expires=thu, 01 jan 1970/i.test(sc) || value === "" || value === "deleted") {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
    if (setCookies.length) this.#save();
  }

  #cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async request(method, pathname, { query, body, headers = {} } = {}) {
    const url = new URL(pathname, this.baseUrl);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
    const h = {
      Accept: "application/json",
      "X-Requested-With": "XMLHttpRequest",
      "User-Agent": "mcp-abasto/1.0",
      ...headers,
    };
    const cookie = this.#cookieHeader();
    if (cookie) h.Cookie = cookie;
    if (method !== "GET") {
      // Laravel valida el header X-XSRF-TOKEN contra la cookie XSRF-TOKEN.
      if (!this.cookies.has("XSRF-TOKEN")) await this.ensureSession();
      h["X-XSRF-TOKEN"] = decodeURIComponent(this.cookies.get("XSRF-TOKEN") ?? "");
      if (body !== undefined) h["Content-Type"] = "application/json";
    }
    const res = await fetch(url, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: "manual",
    });
    this.#storeCookies(res);
    const text = await res.text();
    if (!res.ok) {
      // Redirección al login (Laravel 302 o Inertia 409 con X-Inertia-Location).
      const location = res.headers.get("location") ?? res.headers.get("x-inertia-location") ?? "";
      if (
        res.status === 401 ||
        ((res.status >= 300 && res.status < 400) || res.status === 409) &&
          /\/login|auth\.abastovirtual\.com/.test(location)
      ) {
        throw new NotLoggedInError();
      }
      let message = text.slice(0, 300);
      try {
        const j = JSON.parse(text);
        if (j?.message) message = j.message;
      } catch {
        // no JSON
      }
      throw new Error(`${method} ${url.pathname} → HTTP ${res.status}: ${message}`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`${method} ${url.pathname}: respuesta no JSON (${text.slice(0, 120)})`);
    }
  }

  async ensureSession() {
    if (this.cookies.has("XSRF-TOKEN") && this.cookies.has("laravel_session")) return;
    // /api/cart no está cacheado en CloudFront y emite las cookies de sesión.
    await this.request("GET", "/api/cart");
  }

  // ---- Productos ----

  searchProducts({ query, page = 1 }) {
    return this.request("GET", "/api/products", { query: { search: query, page } });
  }

  listCategoryProducts({ category, page = 1, perPage = 16 }) {
    return this.request("GET", "/api/products", {
      query: { category, page, per_page: perPage },
    });
  }

  async getCategories() {
    // Página Inertia: devuelve las props (incluye la lista de categorías) como JSON.
    const data = await this.request("GET", "/productos/verduleria", {
      headers: INERTIA_HEADERS,
    });
    return data?.props?.categories ?? [];
  }

  // ---- Carrito ----

  async getCart() {
    const cart = await this.request("GET", "/api/cart");
    if (cart.cartShare) {
      this.cartShare = cart.cartShare;
      this.#save();
    }
    return cart;
  }

  /** Fija cantidades absolutas. quantity 0 quita el ítem. */
  async setItems(items) {
    const body =
      items.length === 1
        ? { id: items[0].product_id, format_id: items[0].format_id, quantity: items[0].quantity }
        : {
            items: items.map((i) => ({ id: i.product_id, format_id: i.format_id, quantity: i.quantity })),
          };
    const res = await this.request("POST", "/api/cart/item", { body });
    if (res.cart_share) {
      this.cartShare = res.cart_share;
      this.#save();
    }
    return res;
  }

  async clearCart() {
    const cart = await this.getCart();
    if (!cart.items.length) return cart;
    await this.setItems(
      cart.items.map((i) => ({ product_id: i.id, format_id: i.format_id, quantity: 0 })),
    );
    return this.getCart();
  }

  async getShareUrl() {
    let code = (await this.getCart()).cartShare ?? this.cartShare;
    if (!code) return null;
    // Igual que el frontend: marca el carrito como compartido.
    try {
      await this.request("POST", "/api/cart/share", { body: { cart_share: code } });
    } catch {
      // no bloqueante
    }
    return `${this.baseUrl}/carrito?c=${code}`;
  }

  /** Carga en esta sesión un carrito compartido (link /carrito?c=CODE). */
  async loadSharedCart(code) {
    const url = new URL(`/carrito?c=${encodeURIComponent(code)}`, this.baseUrl);
    const res = await fetch(url, {
      headers: { Cookie: this.#cookieHeader(), "User-Agent": "mcp-abasto/1.0" },
      redirect: "manual",
    });
    this.#storeCookies(res);
    await res.arrayBuffer();
    return this.getCart();
  }

  resetSession() {
    this.cookies.clear();
    this.cartShare = null;
    this.#save();
  }

  // ---- Login (código de verificación por email, el mismo flujo que usa el checkout) ----

  /** Envía un código de 6 dígitos al email. */
  sendLoginCode(email) {
    return this.request("POST", "/api/checkout/otp/send", { body: { email: email.trim().toLowerCase() } });
  }

  /** Verifica el código. Si es correcto, la sesión queda asociada al usuario. */
  verifyLoginCode(email, code) {
    return this.request("POST", "/api/checkout/otp/verify", {
      body: { email: email.trim().toLowerCase(), otp: String(code).trim() },
    });
  }

  // ---- Pedidos (requieren sesión iniciada) ----

  /** Props Inertia de /compras: { auth, orders: {data, current_page, last_page}, filters, cartConflict, … } */
  async getOrdersPage({ page = 1, dateFrom, dateTo, status } = {}) {
    const data = await this.request("GET", "/compras", {
      headers: INERTIA_HEADERS,
      query: { page, date_from: dateFrom, date_to: dateTo, order_status: status },
    });
    return data?.props ?? {};
  }

  async getOrder(id) {
    const data = await this.request("GET", `/compras/${encodeURIComponent(id)}`, {
      headers: INERTIA_HEADERS,
    });
    return data?.props?.order;
  }

  /** Devuelve el usuario logueado o null. */
  async whoami() {
    try {
      const props = await this.getOrdersPage();
      return props?.auth?.user ?? null;
    } catch (e) {
      if (e instanceof NotLoggedInError) return null;
      throw e;
    }
  }
}

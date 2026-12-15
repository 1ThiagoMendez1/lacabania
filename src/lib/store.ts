import { create } from 'zustand';
import { Mesa, Producto, MenuItem, Orden, Usuario, ItemOrden, EstadoComanda, MetodoPago, Rol, Gasto } from './types';
import { supabase } from './supabase';
import { uuidv4 } from './utils';
import { mapOrderItem } from './orderItems';
import { getBogotaDateString, getBogotaISOString, getBogotaCurrentDate } from './dateUtils';

// (QZ Tray eliminado - impresión vía servicio Node.js local + cola Supabase)

interface POSState {
  user: Usuario | null;
  usuarios: Usuario[];
  mesas: Mesa[];
  productos: Producto[];
  menuItems: MenuItem[];
  ordenes: Orden[];
  permisos: Record<Rol, string[]>;
  isInitialized: boolean;
  initialError: boolean;
  historyStatus: 'idle' | 'loading' | 'ready' | 'error';
  loadHistory: () => Promise<void>;
  isCajaCerrada: boolean;
  cierresDiarios: string[];
  cierresLoaded: boolean;
  cierresError: string | null;
  refreshCierresDiarios: () => Promise<void>;
  fechaOperativa: string;
  isQzConnected: boolean;
  isQzConnecting: boolean;
  availablePrinters: string[];
  printerMappings: Record<string, string>;
  ipServidorImpresion: string;
  
  // Actions
  fetchInitialData: () => Promise<void>;
  setupRealtime: () => void;
  refreshOrdenesYMesas: () => Promise<void>;
  refreshMenuItems: () => Promise<void>;
  decrementMenuItemStock: (menuItemId: string, cantidad: number) => Promise<void>;
  setUser: (user: Usuario | null) => void;
  login: (pin: string) => Promise<Usuario | null>;
  logout: () => void;
  setUsuarios: (usuarios: Usuario[]) => void;
  addUsuario: (usuario: Usuario) => Promise<void>;
  updateUsuario: (id: string, updates: Partial<Usuario>) => Promise<void>;
  deleteUsuario: (id: string) => Promise<void>;
  updateMesaEstado: (mesaId: number, estado: Mesa['estado'], meseroId?: string) => Promise<void>;
  updateMesa: (mesaId: number, updates: Partial<Mesa>) => Promise<void>;
  addMesa: (mesa: Mesa) => Promise<void>;
  deleteMesa: (mesaId: number) => Promise<void>;
  saveComanda: (orden: Orden, nueva: boolean) => Promise<void>;
  updateOrden: (ordenId: string, updates: Partial<Orden>) => Promise<void>;
  updateItemEstado: (ordenId: string, itemId: string, estado: EstadoComanda) => Promise<void>;
  cancelarItemsOrden: (ordenId: string, items: { id: string; cantidad: number }[], observaciones: string, usuarioId: string, solicitudId: string, reemplazoId?: string) => Promise<{ canceledItems: ItemOrden[]; replacementItems: ItemOrden[] }>;
  cancelarItemOrden: (ordenId: string, itemId: string, cantidad: number, observaciones: string, usuarioId: string, solicitudId: string, reemplazoId?: string) => Promise<{ canceledItem: ItemOrden; replacementItem?: ItemOrden }>;
  updateStock: (productoId: string, cantidad: number) => Promise<void>;
  adjustStock: (productoId: string, nuevoStock: number) => Promise<void>;
  addProducto: (producto: Producto) => Promise<void>;
  updateProducto: (id: string, updates: Partial<Producto>) => Promise<void>;
  deleteProducto: (id: string) => Promise<void>;
  addMenuItem: (item: MenuItem) => Promise<void>;
  updateMenuItem: (id: string, updates: Partial<MenuItem>) => Promise<void>;
  deleteMenuItem: (id: string) => Promise<void>;
  closeOrden: (ordenId: string, mesaId: number, metodoPago: MetodoPago, propina?: number) => Promise<void>;
  togglePermiso: (rol: Rol, menuLabel: string) => Promise<void>;
  setCajaCerrada: (cerrada: boolean) => void;
  syncBusinessDay: () => void;
  connectQz: () => Promise<void>;
  updatePrinterMapping: (stationId: string, printerName: string) => Promise<void>;
  updateIpServidorImpresion: (ip: string) => Promise<void>;
  printTicket: (stationId: string, data: any[]) => Promise<void>;
  checkQzConnection: () => Promise<void>;
  gastos: Gasto[];
  fetchGastos: () => Promise<void>;
  addGasto: (gasto: Omit<Gasto, 'id'>) => Promise<void>;
  deleteGasto: (id: string) => Promise<void>;
}

const mapOrden = (o: any): Orden => ({
  id: o.id,
  consecutivo: o.consecutivo,
  mesaId: o.mesa_id,
  meseroId: o.mesero_id,
  estado: o.estado,
  metodoPago: o.metodo_pago,
  propina: Number(o.propina || 0),
  facturaElectronicaId: o.factura_electronica_id,
  clienteNombre: o.cliente_nombre,
  rating: o.cliente_documento ? (o.cliente_documento.startsWith('{') ? JSON.parse(o.cliente_documento).rating : parseInt(o.cliente_documento, 10)) : undefined,
  ratingObservacion: o.cliente_documento && o.cliente_documento.startsWith('{') ? JSON.parse(o.cliente_documento).obs : undefined,
  createdAt: o.created_at,
  updatedAt: o.updated_at,
  items: (o.items || []).map(mapOrderItem)
});

async function checkCancellation(orderId: string, requested: { id: string; cantidad: number }[], replacement?: string) {
  const { data, error } = await supabase.from('ordenes').select('id, items:items_orden(id,estado,cantidad)')
    .eq('id', orderId).eq('estado', 'ABIERTA').single();
  if (error || !data?.items) throw new Error('No se pudo verificar el pedido abierto.');
  const active = data.items.filter(i => i.estado !== 'CANCELADO');
  for (const item of requested) {
    const current = active.find(i => i.id === item.id);
    if (!current || current.estado === 'ENTREGADO' || current.cantidad < item.cantidad) {
      throw new Error('No puedes cancelar un plato entregado o modificado. Actualiza el pedido.');
    }
  }
  if (!replacement && requested.reduce((n, i) => n + i.cantidad, 0) >= active.reduce((n, i) => n + i.cantidad, 0)) {
    throw new Error('No se puede dejar la mesa sin pedido. Selecciona un reemplazo.');
  }
}

// Fetch complete financial history without PostgREST's 1,000-row truncation.
const ORDER_HISTORY_PAGE_SIZE = 400;
const ORDER_REFRESH_RECENT_LIMIT = 120;
async function loadEntireOrderHistory() {
  // Oldest first so new sales do not shift the offsets of later pages.
  const page = (offset: number) => supabase.from('ordenes')
    .select('*, items:items_orden(*)')
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .range(offset, offset + ORDER_HISTORY_PAGE_SIZE - 1);

  const rows: Orden[] = [];
  for (let offset = 0; ; offset += 2 * ORDER_HISTORY_PAGE_SIZE) {
    const pages = await Promise.all([page(offset), page(offset + ORDER_HISTORY_PAGE_SIZE)]);
    for (const { data, error } of pages) {
      if (error || !data) throw error || new Error('Historial incompleto');
      rows.push(...data.map(mapOrden));
      if (data.length < ORDER_HISTORY_PAGE_SIZE) return rows.reverse();
    }
  }
}

let sessionVersion = 0;
let initializing = false;
let createRpcMissing = false;

let realtimeSubscriptionCreated = false;
let activeOrdersRefresh: Promise<void> | null = null;

export const usePOSStore = create<POSState>((set, get) => ({
  user: typeof window !== 'undefined' && (() => {
    const savedUser = sessionStorage.getItem('user_session');
    const timestampStr = sessionStorage.getItem('session_timestamp');
    if (savedUser && timestampStr) {
      const timestamp = parseInt(timestampStr, 10);
      const twoHours = 2 * 60 * 60 * 1000;
      if (Date.now() - timestamp < twoHours) {
        try {
          sessionStorage.setItem('session_timestamp', Date.now().toString());
          return JSON.parse(savedUser);
        } catch (e) {}
      }
    }
    return null;
  })() || null,
  usuarios: [],
  permisos: {
    ADMINISTRADOR: ["Dashboard", "Mesas", "Entregas", "Asado", "Parrilla", "Cocina", "Bar", "Caja", "Menú Carta", "Inventario", "Personal", "Reportes & AI", "Impresoras", "Historial Meseros", "Historial Pedidos"],
    MESERO: ["Mesas", "Entregas", "Asado", "Parrilla", "Cocina", "Bar"],
    CAJERO: ["Caja"],
  },
  mesas: [],
  productos: [],
  menuItems: [],
  ordenes: [],
  isInitialized: false,
  initialError: false,
  historyStatus: 'idle',
  loadHistory: async () => {
    if (!get().isInitialized || ['loading', 'ready'].includes(get().historyStatus)) return;
    const version = sessionVersion;
    const initial = new Map(get().ordenes.map(o => [o.id, o]));
    set({ historyStatus: 'loading' });
    try {
      const orders = await loadEntireOrderHistory();
      if (version !== sessionVersion) return;
      const merged = new Map(orders.map(o => [o.id, o]));
      // Preserve edits and payments received while the archive was loading.
      for (const live of get().ordenes) {
        if (initial.get(live.id) !== live || !merged.has(live.id)) merged.set(live.id, live);
      }
      set({ ordenes: [...merged.values()], historyStatus: 'ready' });
    } catch (error) {
      if (version !== sessionVersion) return;
      console.error('Error al cargar historial:', error);
      set({ historyStatus: 'error' });
    }
  },
  isCajaCerrada: false,
  cierresDiarios: [],
  cierresLoaded: false,
  cierresError: null,
  fechaOperativa: '',
  isQzConnected: false,
  isQzConnecting: false,
  availablePrinters: [],
  printerMappings: {},
  ipServidorImpresion: 'localhost',
  gastos: [],
  setCajaCerrada: (cerrada) => set({ isCajaCerrada: cerrada }),
  syncBusinessDay: () => {
    const today = getBogotaDateString();
    if (!get().isInitialized || today === get().fechaOperativa) return;
    const localClose = typeof window !== 'undefined' && !!localStorage.getItem(`cierre_${today}`);
    set({ fechaOperativa: today, isCajaCerrada: get().cierresDiarios.includes(today) || localClose });
  },

  refreshCierresDiarios: async () => {
    const version = sessionVersion;
    try {
      const fechas: string[] = [];
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await supabase.from('cierres_diarios')
          .select('fecha').order('fecha', { ascending: false }).range(offset, offset + 499);
        if (error) throw new Error(error.message);
        fechas.push(...(data || []).map(row => row.fecha));
        if (!data || data.length < 500) break;
      }
      if (version !== sessionVersion) return;
      const today = getBogotaDateString();
      const previous = get().cierresDiarios;
      const unchanged = fechas.length === previous.length && fechas.every((day, i) => day === previous[i]);
      set({ fechaOperativa: today, cierresDiarios: unchanged ? previous : fechas, cierresLoaded: true, cierresError: null,
        isCajaCerrada: fechas.includes(today) });
    } catch (error) {
      if (version !== sessionVersion) return;
      set({ cierresError: error instanceof Error ? error.message : 'No se pudieron consultar los cierres.' });
    }
  },

  fetchInitialData: async () => {
    if (initializing || get().isInitialized) return;
    initializing = true;
    const version = sessionVersion;
    set({ initialError: false });
    try {
      const [usuariosRes, mesasRes, productosRes, menuRes, ordenesRes, permisosRes, configImpresorasRes, gastosRes] = await Promise.all([
        supabase.from('usuarios').select('*'),
        supabase.from('mesas').select('*'),
        supabase.from('productos').select('*'),
        supabase.from('menu_items').select('*'),
        supabase.from('ordenes').select('*, items:items_orden(*)').eq('estado', 'ABIERTA'),
        supabase.from('permisos').select('*'),
        supabase.from('configuracion_impresoras').select('*').eq('id', 'default').maybeSingle(),
        supabase.from('gastos').select('*').order('fecha', { ascending: false }),
      ]);
      if (version !== sessionVersion) return;
      const error = ordenesRes.error || mesasRes.error || gastosRes.error;
      if (error) throw error;
      if (usuariosRes.error) console.error("Error al cargar usuarios de Supabase:", usuariosRes.error);
      if (productosRes.error) console.error("Error al cargar productos de Supabase:", productosRes.error);
      if (menuRes.error) console.error("Error al cargar menú de Supabase:", menuRes.error);
      if (permisosRes.error) console.error("Error al cargar permisos de Supabase:", permisosRes.error);
      if (configImpresorasRes.error) console.error("Error al cargar configuracion de impresoras de Supabase:", configImpresorasRes.error);

      const permisosParsed: Record<string, string[]> = {
        ADMINISTRADOR: ["Dashboard", "Mesas", "Asado", "Parrilla", "Cocina", "Bar", "Caja", "Menú Carta", "Inventario", "Personal", "Reportes & AI", "Impresoras", "Historial Meseros", "Historial Pedidos"],
        MESERO: ["Mesas", "Asado", "Parrilla", "Cocina", "Bar"],
        CAJERO: ["Dashboard", "Mesas", "Caja"],
      };
      if (permisosRes.data) {
        permisosRes.data.forEach(p => {
          permisosParsed[p.rol] = p.labels;
        });
      }
      // Compatibilidad retroactiva de permisos
      if (!permisosParsed.CAJERO.includes("Cierre Diario")) permisosParsed.CAJERO.push("Cierre Diario");
      if (!permisosParsed.CAJERO.includes("Mesas")) permisosParsed.CAJERO.push("Mesas");
      if (!permisosParsed.CAJERO.includes("Caja")) permisosParsed.CAJERO.push("Caja");

      // Inyectar "Entregas" si falta
      if (permisosParsed.ADMINISTRADOR && !permisosParsed.ADMINISTRADOR.includes("Entregas")) permisosParsed.ADMINISTRADOR.push("Entregas");
      if (permisosParsed.MESERO && !permisosParsed.MESERO.includes("Entregas")) permisosParsed.MESERO.push("Entregas");

      // Inyectar "Historial Pedidos" si falta
      if (permisosParsed.ADMINISTRADOR && !permisosParsed.ADMINISTRADOR.includes("Historial Pedidos")) permisosParsed.ADMINISTRADOR.push("Historial Pedidos");

      permisosParsed.CAJERO = permisosParsed.CAJERO.filter(p => p !== "Dashboard");

      const productosMapped = (productosRes.data || []).map((p: any) => ({
        id: p.id,
        sku: p.sku,
        nombre: p.nombre,
        descripcion: p.descripcion,
        precio: p.precio,
        categoria: p.categoria,
        estacion: p.estacion,
        imagen: p.imagen,
        stock: p.stock,
        stockMinimo: p.stock_minimo,
        unidadMedida: p.unidad_medida,
        costoProveedor: p.costo_proveedor,
        fechaVencimiento: p.fecha_vencimiento,
        ubicacion: p.ubicacion
      }));

      const menuMapped = (menuRes.data || []).map((m: any) => {
        let stock: number | undefined;
        let cleanedDescripcion = m.descripcion || "";
        const stockMatch = cleanedDescripcion.match(/^\[STOCK:(\d+)\]\s*/);
        if (stockMatch) {
          stock = parseInt(stockMatch[1], 10);
          cleanedDescripcion = cleanedDescripcion.replace(/^\[STOCK:\d+\]\s*/, "");
        }
        return {
          id: m.id,
          nombre: m.nombre,
          descripcion: cleanedDescripcion,
          precio: m.precio,
          categoria: m.categoria,
          estacion: m.estacion,
          imagen: m.imagen,
          disponible: m.disponible,
          stock
        };
      });

      const usuariosMapped = (usuariosRes.data || []).map((u: any) => {
        let rawPhone = u.telefono || "";
        let phone = rawPhone;
        let sueldo: number | undefined;
        if (rawPhone.includes("|")) {
          const parts = rawPhone.split("|");
          phone = parts[0];
          sueldo = parts[1] ? Number(parts[1]) : undefined;
        }
        return {
          id: u.id,
          nombre: u.nombre,
          cedula: u.cedula,
          rol: u.rol,
          pin: u.pin,
          telefono: phone || undefined,
          sueldo: sueldo,
          estado: u.estado,
          fechaIngreso: u.fecha_ingreso,
          fotoDocumento: u.foto_documento,
        };
      });

      const ordenesMapped = (ordenesRes.data || []).map(mapOrden);

      const mesasMapped = (mesasRes.data || []).map((m: any) => ({
        id: m.id,
        numero: m.numero,
        zona: m.zona,
        capacidad: m.capacidad,
        estado: m.estado,
        meseroId: m.mesero_id || undefined,
        ordenActivaId: m.orden_activa_id || undefined,
        tiempoAbierta: m.tiempo_abierta || undefined,
      }));

      const activeFecha = getBogotaDateString();
      const isClosed = typeof window !== 'undefined' && !!localStorage.getItem(`cierre_${activeFecha}`);

      let savedMappings: Record<string, string> = {};
      let ipServidor = 'localhost';
      let savedAvailablePrinters: string[] = [];
      if (configImpresorasRes.data) {
        ipServidor = configImpresorasRes.data.ip_servidor || 'localhost';
        savedMappings = configImpresorasRes.data.mappings || {};
        savedAvailablePrinters = configImpresorasRes.data.available_printers || [];
      } else {
        if (typeof window !== 'undefined') {
          const raw = localStorage.getItem('printer_mappings');
          if (raw) {
            try {
              savedMappings = JSON.parse(raw);
            } catch (e) {
              console.error("Error parsing printer mappings:", e);
            }
          }
          const savedIp = localStorage.getItem('ip_servidor_impresion');
          if (savedIp) {
            ipServidor = savedIp;
          }
        }
      }

      set({
        usuarios: usuariosMapped,
        mesas: mesasMapped,
        productos: productosMapped,
        menuItems: menuMapped,
        ordenes: ordenesMapped,
        permisos: permisosParsed as Record<Rol, string[]>,
        isInitialized: true,
        fechaOperativa: activeFecha,
        isCajaCerrada: isClosed,
        printerMappings: savedMappings,
        ipServidorImpresion: ipServidor,
        availablePrinters: savedAvailablePrinters,
        isQzConnected: savedAvailablePrinters.length > 0,
        gastos: gastosRes.data || []
      });

      void get().refreshCierresDiarios();
      get().setupRealtime();
      if (configImpresorasRes.error) void get().checkQzConnection();
    } catch (error) {
      if (version === sessionVersion) set({ initialError: true });
      console.error('Error al iniciar POS:', error);
    } finally {
      if (version === sessionVersion) initializing = false;
    }
  },

  refreshOrdenesYMesas: () => {
    if (activeOrdersRefresh) return activeOrdersRefresh;
    const version = sessionVersion;
    const initialOrders = get().ordenes;
    const initialTables = get().mesas;
    activeOrdersRefresh = (async () => {
    const [mesasRes, ordenesRes] = await Promise.all([
      supabase.from('mesas').select('*'),
      Promise.all([
        supabase.from('ordenes').select('*, items:items_orden(*)').eq('estado', 'ABIERTA'),
        supabase.from('ordenes').select('*, items:items_orden(*)')
          .order('updated_at', { ascending: false }).limit(ORDER_REFRESH_RECENT_LIMIT)
      ]).then(([active, recent]) => {
        const error = active.error || recent.error;
        if (error) return { data: null, error };
        const rows = new Map<string, any>();
        for (const row of [...(active.data || []), ...(recent.data || [])]) rows.set(row.id, row);
        return { data: [...rows.values()], error: null };
      })
    ]);

    if (version !== sessionVersion) return;
    if (mesasRes.error) console.error("Error al refrescar mesas:", mesasRes.error);
    if (ordenesRes.error) console.error("Error al refrescar órdenes:", ordenesRes.error);

    if (mesasRes.data && ordenesRes.data) {
      const ordenesMapped = ordenesRes.data.map(mapOrden);
      const returned = new Set(ordenesMapped.map(o => o.id));
      const missing = initialOrders.filter(o => o.estado === 'ABIERTA' && !returned.has(o.id));
      // A late poll may have missed the 120 most recent payments.
      if (missing.length) {
        const verified = await supabase.from('ordenes').select('*, items:items_orden(*)')
          .in('id', missing.map(o => o.id));
        if (version !== sessionVersion) return;
        if (verified.data) ordenesMapped.push(...verified.data.map(mapOrden));
      }
      
      const mesasMapped = mesasRes.data.map((m: any) => ({
        id: m.id,
        numero: m.numero,
        zona: m.zona,
        capacidad: m.capacidad,
        estado: m.estado,
        meseroId: m.mesero_id || undefined,
        ordenActivaId: m.orden_activa_id || undefined,
        tiempoAbierta: m.tiempo_abierta || undefined,
      }));

      // Keep closed history intact. Replace changed snapshots only, so unchanged
      // polls do not re-render every POS screen.
      const incoming = new Map(ordenesMapped.map(o => [o.id, o]));
      const previousOrders = get().ordenes;
      // Never infer cancellation from a partial response or undo a write
      // confirmed after this request started.
      const original = new Map(initialOrders.map(o => [o.id, o]));
      const nextOrders = previousOrders.map(o => {
        const latest = incoming.get(o.id);
        incoming.delete(o.id);
        if (o !== original.get(o.id) || !latest) return o;
        return JSON.stringify(latest) !== JSON.stringify(o) ? latest : o;
      });
      nextOrders.push(...incoming.values());
      const previousMesas = get().mesas;
      const nextMesas = previousMesas !== initialTables ? previousMesas : mesasMapped.sort((a, b) => a.id - b.id);
      const changedOrders = nextOrders.length !== previousOrders.length ||
        nextOrders.some((o, index) => o !== previousOrders[index]);
      const changedMesas = JSON.stringify(nextMesas) !== JSON.stringify(previousMesas);
      if (changedOrders || changedMesas) {
        set({
          ...(changedOrders ? { ordenes: nextOrders } : {}),
          ...(changedMesas ? { mesas: nextMesas } : {})
        });
      }
    }
    })().finally(() => { activeOrdersRefresh = null; });
    return activeOrdersRefresh;
  },

  refreshMenuItems: async () => {
    const { data, error } = await supabase.from('menu_items').select('*');
    if (error) {
      console.error("Error al refrescar menú:", error);
      return;
    }
    const menuMapped = (data || []).map((m: any) => {
      let stock: number | undefined;
      let cleanedDescripcion = m.descripcion || "";
      const stockMatch = cleanedDescripcion.match(/^\[STOCK:(\d+)\]\s*/);
      if (stockMatch) {
        stock = parseInt(stockMatch[1], 10);
        cleanedDescripcion = cleanedDescripcion.replace(/^\[STOCK:\d+\]\s*/, "");
      }
      return {
        id: m.id,
        nombre: m.nombre,
        descripcion: cleanedDescripcion,
        precio: m.precio,
        categoria: m.categoria,
        estacion: m.estacion,
        imagen: m.imagen,
        disponible: m.disponible,
        stock
      };
    });
    if (JSON.stringify(get().menuItems) !== JSON.stringify(menuMapped)) set({ menuItems: menuMapped });
  },

  decrementMenuItemStock: async (menuItemId: string, cantidad: number) => {
    const m = get().menuItems.find(item => item.id === menuItemId);
    if (!m || m.stock === undefined) return;
    const newStock = Math.max(0, m.stock - cantidad);
    
    // Optimistic update
    set((state) => ({
      menuItems: state.menuItems.map(item => item.id === menuItemId ? { ...item, stock: newStock } : item)
    }));

    const dbDesc = `[STOCK:${newStock}] ${m.descripcion || ''}`;
    const { error } = await supabase.from('menu_items').update({ descripcion: dbDesc }).eq('id', menuItemId);
    if (error) console.error("Error al actualizar stock de plato:", error);
  },

  setupRealtime: () => {
    // The store is shared across routes. Do not tear down/recreate subscriptions
    // every time a page mounts: this can interrupt other Realtime listeners.
    if (realtimeSubscriptionCreated) return;
    realtimeSubscriptionCreated = true;
    // Several changes to the same order can arrive in a burst.
    // Coalesce them to avoid loading every order three times.
    let refreshTimeout: ReturnType<typeof setTimeout> | null = null;
    const scheduleOrdenesRefresh = () => {
      if (refreshTimeout) clearTimeout(refreshTimeout);
      refreshTimeout = setTimeout(() => {
        refreshTimeout = null;
        void get().refreshOrdenesYMesas().catch(err => console.error('Realtime refresh failed:', err));
      }, 200);
    };
    supabase
      .channel('mesas-channel')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'mesas' },
        (payload) => {
          console.log("Realtime: mesas change detected", payload.eventType);
          scheduleOrdenesRefresh();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'ordenes' },
        (payload) => {
          console.log("Realtime: ordenes change detected", payload.eventType);
          scheduleOrdenesRefresh();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'items_orden' },
        (payload) => {
          console.log("Realtime: items_orden change detected", payload.eventType);
          scheduleOrdenesRefresh();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'menu_items' },
        (payload) => {
          console.log("Realtime: menu_items change detected", payload.eventType);
          get().refreshMenuItems();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'configuracion_impresoras' },
        (payload) => {
          const { eventType, new: newRecord } = payload;
          if (eventType === 'INSERT' || eventType === 'UPDATE') {
            if (newRecord.id === 'default') {
              const printers = newRecord.available_printers || [];
              set({
                ipServidorImpresion: newRecord.ip_servidor || 'localhost',
                printerMappings: newRecord.mappings || {},
                availablePrinters: printers,
                isQzConnected: printers.length > 0
              });
              if (typeof window !== 'undefined') {
                localStorage.setItem('printer_mappings', JSON.stringify(newRecord.mappings || {}));
                localStorage.setItem('ip_servidor_impresion', newRecord.ip_servidor || 'localhost');
              }
            }
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'gastos' },
        (payload) => {
          console.log("Realtime: gastos change detected", payload.eventType);
          get().fetchGastos();
        }
      )
      .subscribe();
  },

  setUser: (user) => {
    if (typeof window !== 'undefined') {
      if (user) {
        sessionStorage.setItem('user_session', JSON.stringify(user));
        sessionStorage.setItem('session_timestamp', Date.now().toString());
      } else {
        sessionStorage.removeItem('user_session');
        sessionStorage.removeItem('session_timestamp');
      }
    }
    set({ user });
  },
  login: async (pin) => {
    // Optimistic check first if already loaded, else query
    let foundUser = get().usuarios.find(u => u.pin === pin && u.estado === 'ACTIVO');
    if (!foundUser) {
      try {
        const { data, error } = await supabase.from('usuarios').select('*').eq('pin', pin).eq('estado', 'ACTIVO').maybeSingle();
        if (error) {
          console.error("Supabase login error:", error);
        }
        if (data) {
          foundUser = data as Usuario;
        }
      } catch (err) {
        console.error("Unexpected login error:", err);
      }
    }
    
    if (foundUser) {
      if (typeof window !== 'undefined') {
        sessionStorage.setItem('user_session', JSON.stringify(foundUser));
        sessionStorage.setItem('session_timestamp', Date.now().toString());
      }
      set({ user: foundUser });
      return foundUser;
    }
    return null;
  },
  logout: () => {
    sessionVersion++;
    initializing = false;
    realtimeSubscriptionCreated = false;
    supabase.removeAllChannels();
    if (typeof window !== 'undefined') {
      sessionStorage.removeItem('user_session');
      sessionStorage.removeItem('session_timestamp');
    }
    set({ 
      user: null, 
      isInitialized: false,
      historyStatus: 'idle',
      initialError: false,
      cierresLoaded: false,
      cierresError: null,
      cierresDiarios: [],
      ordenes: [],
      mesas: [],
      productos: [],
      menuItems: [],
      isCajaCerrada: false,
      fechaOperativa: ''
    });
  },
  setUsuarios: (usuarios) => set({ usuarios }),
  addUsuario: async (usuario) => {
    const id = uuidv4();
    const newUser = { ...usuario, id };
    
    const serializedTelefono = `${newUser.telefono || ""}|${newUser.sueldo !== undefined ? newUser.sueldo : ""}`;

    const { error } = await supabase.from('usuarios').insert({
      id,
      nombre: newUser.nombre,
      cedula: newUser.cedula,
      rol: newUser.rol,
      pin: newUser.pin,
      telefono: serializedTelefono,
      estado: newUser.estado,
      fecha_ingreso: newUser.fechaIngreso,
      foto_documento: newUser.fotoDocumento || null
    });
    
    if (error) {
      console.error("Error al insertar usuario en Supabase:", error.message, "Detalles:", error.details, "Código:", error.code, error);
      throw new Error(error.message);
    }

    set((state) => ({ usuarios: [...state.usuarios, newUser] }));
  },
  updateUsuario: async (id, updates) => {
    const dbUpdates: any = {};
    if (updates.nombre !== undefined) dbUpdates.nombre = updates.nombre;
    if (updates.cedula !== undefined) dbUpdates.cedula = updates.cedula;
    if (updates.rol !== undefined) dbUpdates.rol = updates.rol;
    if (updates.pin !== undefined) dbUpdates.pin = updates.pin;
    if (updates.estado !== undefined) dbUpdates.estado = updates.estado;
    if (updates.fechaIngreso !== undefined) dbUpdates.fecha_ingreso = updates.fechaIngreso;
    if (updates.fotoDocumento !== undefined) dbUpdates.foto_documento = updates.fotoDocumento;

    if (updates.telefono !== undefined || updates.sueldo !== undefined) {
      const current = get().usuarios.find(u => u.id === id);
      const newPhone = updates.telefono !== undefined ? updates.telefono : (current?.telefono || "");
      const newSueldo = updates.sueldo !== undefined ? updates.sueldo : (current?.sueldo);
      dbUpdates.telefono = `${newPhone}|${newSueldo !== undefined ? newSueldo : ""}`;
    }

    const { error } = await supabase.from('usuarios').update(dbUpdates).eq('id', id);
    if (error) {
      console.error("Error al actualizar usuario en Supabase:", error.message, "Detalles:", error.details, "Código:", error.code, error);
      throw new Error(error.message);
    }

    set((state) => ({
      usuarios: state.usuarios.map(u => {
        if (u.id === id) {
          const newCedula = updates.cedula || u.cedula;
          const newPin = newCedula.length >= 4 ? newCedula.slice(-4) : newCedula;
          return { ...u, ...updates, pin: newPin };
        }
        return u;
      })
    }));
  },
  deleteUsuario: async (id) => {
    set((state) => ({ usuarios: state.usuarios.filter(u => u.id !== id) }));
    const { error } = await supabase.from('usuarios').delete().eq('id', id);
    if (error) {
      console.error("Error al eliminar usuario de Supabase:", error.message, "Detalles:", error.details, "Código:", error.code, error);
    }
  },
  updateMesaEstado: async (mesaId, estado, meseroId) => {
    const previous = get().mesas.find(m => m.id === mesaId);
    if (!previous) throw new Error('Mesa desconocida.');
    const isLibre = estado === 'LIBRE';
    const payload = isLibre ? { estado, mesero_id: null, orden_activa_id: null }
      : { estado, mesero_id: meseroId };
    try {
      if (estado !== 'EN PEDIDO') {
        if (get().ordenes.some(o => o.mesaId === mesaId && o.estado === 'ABIERTA')) {
          throw new Error('La mesa tiene un pedido abierto. Debe cobrarse en Caja.');
        }
        const check = await supabase.from('ordenes').select('id')
          .eq('mesa_id', mesaId).eq('estado', 'ABIERTA').limit(1);
        if (check.error || !check.data || check.data.length) {
          throw new Error('No se pudo confirmar que la mesa esté sin pedidos. Revisa Caja.');
        }
      }
      const { data, error } = await supabase.from('mesas').update(payload)
        .eq('id', mesaId).eq('estado', previous.estado).select('id').single();
      if (error) throw new Error(error.message || 'No se pudo actualizar mesa');
      if (!data) throw new Error('La mesa cambió. Actualiza el mapa.');
      set(state => ({ mesas: state.mesas.map(m => m.id === mesaId ? {
        ...m, estado, meseroId: isLibre ? undefined : meseroId ?? m.meseroId,
        ordenActivaId: isLibre ? undefined : m.ordenActivaId
      } : m) }));
    } catch (error) {
      await get().refreshOrdenesYMesas();
      throw error;
    }
  },
  updateMesa: async (mesaId, updates) => {
    // An edit form can outlive the table's previous occupancy.
    const { numero, zona, capacidad } = updates;
    const { error } = await supabase.from('mesas').update({ numero, zona, capacidad }).eq('id', mesaId);
    if (error) throw new Error(error.message);
    set(state => ({ mesas: state.mesas.map(m => m.id === mesaId ? {
      ...m, numero: numero ?? m.numero, zona: zona ?? m.zona, capacidad: capacidad ?? m.capacidad
    } : m) }));
  },
  addMesa: async (mesa) => {
    set((state) => ({ mesas: [...state.mesas, mesa].sort((a, b) => a.id - b.id) }));
    const dbMesa = {
      id: mesa.id,
      numero: mesa.numero,
      zona: mesa.zona,
      capacidad: mesa.capacidad,
      estado: mesa.estado,
      mesero_id: mesa.meseroId || null,
      orden_activa_id: mesa.ordenActivaId || null,
      tiempo_abierta: mesa.tiempoAbierta || null
    };
    const { error } = await supabase.from('mesas').insert(dbMesa);
    if (error) {
      console.error("Error al añadir mesa en Supabase:", error.message, "Detalles:", error.details, "Código:", error.code, error);
      set((state) => ({ mesas: state.mesas.filter(m => m.id !== mesa.id) }));
      throw new Error(error.message || "Error al crear la mesa");
    }
  },
  deleteMesa: async (mesaId) => {
    if (get().ordenes.some(o => o.mesaId === mesaId && o.estado === 'ABIERTA')) {
      throw new Error('No se puede eliminar una mesa con pedido abierto.');
    }
    const { error } = await supabase.from('mesas').delete().eq('id', mesaId);
    if (error) {
      console.error("Error al eliminar mesa de Supabase:", error);
      throw new Error("No se puede eliminar la mesa porque tiene pedidos o historial asociado. Ponla en 'FUERA SERVICIO' si ya no la vas a usar.");
    }
    set((state) => ({ mesas: state.mesas.filter(m => m.id !== mesaId) }));
  },
  saveComanda: async (orden, nueva) => {
    const { id, mesaId, items } = orden;
    if (!items.length || get().isCajaCerrada) throw new Error('No se puede enviar esta comanda.');
    try {
      const open = await supabase.from('ordenes').select('id')
        .eq('mesa_id', mesaId).eq('estado', 'ABIERTA');
      if (open.error || !open.data) throw new Error('No se pudo verificar la mesa.');
      if (open.data.some(row => row.id !== id) || (!nueva && !open.data.length)) {
        throw new Error('El pedido de la mesa cambió. Revisa la cuenta antes de continuar.');
      }
      // A retry after a lost response carries the original UUIDs. Never
      // overwrite a previously served or canceled line.
      const lines = items.map(i => ({
        id: i.id, orden_id: id, menu_item_id: i.menuItemId, nombre: i.nombre,
        cantidad: i.cantidad, precio_unitario: i.precioUnitario, notas: i.notas,
        estacion: i.estacion, estado: i.estado, created_at: i.createdAt
      }));
      let created = false;
      if (!open.data.length) {
        if (!createRpcMissing) {
          const rpc = await supabase.rpc('pos_crear_comanda', {
            p_id: id, p_mesa: mesaId, p_mesero: orden.meseroId, p_fecha: orden.createdAt, p_platos: lines
          });
          // During rollout only fall back when PostgREST confirms the function is absent.
          if (rpc.error?.code === 'PGRST202') createRpcMissing = true;
          else if (rpc.error) throw new Error(rpc.error.message);
          else created = true;
        }
        if (!created) {
          const insert = await supabase.from('ordenes').insert({
            id, mesa_id: mesaId, mesero_id: orden.meseroId, estado: 'ABIERTA',
            created_at: orden.createdAt, updated_at: orden.updatedAt
          });
          if (insert.error) throw new Error(insert.error.message);
        }
      }
      if (!created) {
        const write = await supabase.from('items_orden').insert(lines);
        if (write.error && write.error.code !== '23505') throw new Error(write.error.message);
      }
      const confirmation = await supabase.from('ordenes').select('*, items:items_orden(*)')
        .eq('id', id).eq('mesa_id', mesaId).eq('estado', 'ABIERTA').single();
      if (confirmation.error || !confirmation.data) throw new Error('No se pudo verificar la comanda guardada.');
      const saved = mapOrden(confirmation.data);
      if (!items.every(i => saved.items.some(line => line.id === i.id && line.menuItemId === i.menuItemId &&
          line.cantidad === i.cantidad && line.estado === i.estado))) {
        throw new Error('Los platos guardados no coinciden. Revisa la cuenta.');
      }
      set(state => ({ ordenes: [...state.ordenes.filter(o => o.id !== id), saved] }));
    } catch (error) {
      await get().refreshOrdenesYMesas().catch(console.error);
      throw error;
    }
    // Inventory and the table label must never turn a confirmed sale into a resubmission.
    if (get().mesas.find(m => m.id === mesaId)?.estado !== 'EN PEDIDO') {
      await get().updateMesaEstado(mesaId, 'EN PEDIDO', orden.meseroId).catch(console.error);
    }
    const counts = new Map<string, number>();
    for (const item of items) counts.set(item.menuItemId, (counts.get(item.menuItemId) || 0) + item.cantidad);
    await Promise.all(Array.from(counts, ([key, qty]) => get().decrementMenuItemStock(key, qty).catch(console.error)));
  },
  updateOrden: async (ordenId, updates) => {
    if (Object.keys(updates).some(key => !['rating', 'ratingObservacion'].includes(key))) {
      throw new Error('Solo Caja puede cerrar un pedido.');
    }
    set((state) => ({ ordenes: state.ordenes.map(o => o.id === ordenId ? { ...o, ...updates } : o) }));
    const dbUpdates: any = { ...updates };
    if (dbUpdates.rating !== undefined || dbUpdates.ratingObservacion !== undefined) {
      const currentOrder = get().ordenes.find(o => o.id === ordenId);
      const newRating = dbUpdates.rating !== undefined ? dbUpdates.rating : currentOrder?.rating;
      const newObs = dbUpdates.ratingObservacion !== undefined ? dbUpdates.ratingObservacion : currentOrder?.ratingObservacion;
      dbUpdates.cliente_documento = JSON.stringify({ rating: newRating, obs: newObs });
      delete dbUpdates.rating;
      delete dbUpdates.ratingObservacion;
    }
    const { error } = await supabase.from('ordenes').update(dbUpdates).eq('id', ordenId);
    if (error) {
      console.error('Error al actualizar orden en Supabase:', error);
      await get().refreshOrdenesYMesas();
      throw new Error(error.message || 'No se pudo actualizar orden');
    }
  },
  updateItemEstado: async (ordenId, itemId, estado) => {
    if (estado === 'CANCELADO') throw new Error('Usa la cancelación por unidades.');
    const { data, error } = await supabase.from('items_orden').update({ estado })
      .eq('id', itemId).eq('orden_id', ordenId).neq('estado', 'CANCELADO').neq('estado', 'ENTREGADO').select('id');
    if (error || !data?.length) {
      await get().refreshOrdenesYMesas();
      throw new Error('No se confirmó la entrega. Revisa el estado del plato.');
    }
    set(state => ({ ordenes: state.ordenes.map(o => o.id === ordenId
      ? { ...o, items: o.items.map(i => i.id === itemId ? { ...i, estado } : i) } : o) }));
  },
  cancelarItemsOrden: async (ordenId, items, observaciones, usuarioId, solicitudId, reemplazoId) => {
    if (!items.length || items.some(item => !Number.isInteger(item.cantidad) || item.cantidad < 1)) throw new Error('Selecciona una cantidad válida.');
    await checkCancellation(ordenId, items, reemplazoId);
    const { data, error } = await supabase.rpc('cancelar_items_orden', {
      p_orden_id: ordenId, p_items: items, p_usuario_id: usuarioId, p_solicitud_id: solicitudId,
      p_observaciones: observaciones.trim() || null, p_reemplazo_id: reemplazoId || null,
    });
    if (error) throw new Error('No se confirmó la cancelación: ' + error.message);
    if (!Array.isArray(data?.items) || !data.canceledItems?.length) throw new Error('No llegó la confirmación del servidor. Revisa el pedido.');
    set(state => ({ ordenes: state.ordenes.map(order => order.id === ordenId ? { ...order, items: data.items.map(mapOrderItem) } : order) }));
    await get().refreshMenuItems().catch(error => console.warn('No se pudo refrescar el menú:', error));
    return { canceledItems: data.canceledItems.map(mapOrderItem), replacementItems: (data.replacementItems || []).map(mapOrderItem) };
  },
  cancelarItemOrden: async (ordenId, itemId, cantidad, observaciones, usuarioId, solicitudId, reemplazoId) => {
    if (!Number.isInteger(cantidad) || cantidad < 1) throw new Error('Selecciona una cantidad válida.');
    await checkCancellation(ordenId, [{ id: itemId, cantidad }], reemplazoId);
    const { data, error } = await supabase.rpc('cancelar_item_orden', {
      p_orden_id: ordenId, p_item_id: itemId, p_cantidad: cantidad,
      p_usuario_id: usuarioId, p_solicitud_id: solicitudId,
      p_observaciones: observaciones.trim() || null, p_reemplazo_id: reemplazoId || null,
    });
    if (error) {
      if (error.code === 'PGRST202' || error.code === '42883') {
        throw new Error('Falta instalar la actualización de cancelaciones en la base de datos.');
      }
      throw new Error('No se confirmó la cancelación: ' + error.message);
    }
    if (!data?.canceledItem || !Array.isArray(data.items)) {
      throw new Error('El servidor no devolvió la confirmación de la cancelación. Revisa el pedido.');
    }
    const items = data.items.map(mapOrderItem);
    set(state => ({ ordenes: state.ordenes.map(order => order.id === ordenId ? { ...order, items } : order) }));
    // The server already committed cancellation, stock and replacement together.
    await get().refreshMenuItems().catch(error => console.warn('No se pudo refrescar el menú:', error));
    return { canceledItem: mapOrderItem(data.canceledItem),
      replacementItem: data.replacementItem ? mapOrderItem(data.replacementItem) : undefined };
  },
  updateStock: async (productoId, cantidad) => {
    const p = get().productos.find(p => p.id === productoId);
    if (!p) return;
    const newStock = Math.max(0, p.stock - cantidad);
    set((state) => ({
      productos: state.productos.map(p => p.id === productoId ? { ...p, stock: newStock } : p)
    }));
    const { error } = await supabase.from('productos').update({ stock: newStock }).eq('id', productoId);
    if (error) console.error("Error al actualizar stock del producto en Supabase:", error);
  },
  adjustStock: async (productoId, nuevoStock) => {
    set((state) => ({
      productos: state.productos.map(p => p.id === productoId ? { ...p, stock: nuevoStock } : p)
    }));
    const { error } = await supabase.from('productos').update({ stock: nuevoStock }).eq('id', productoId);
    if (error) console.error("Error al ajustar stock del producto en Supabase:", error);
  },
  addProducto: async (producto) => {
    const id = uuidv4();
    const newProducto = { ...producto, id };
    
    set((state) => ({ productos: [...state.productos, newProducto] }));
    
    const { error } = await supabase.from('productos').insert({
      id,
      sku: newProducto.sku,
      nombre: newProducto.nombre,
      descripcion: newProducto.descripcion,
      precio: newProducto.precio,
      categoria: newProducto.categoria,
      estacion: newProducto.estacion,
      stock: newProducto.stock,
      stock_minimo: newProducto.stockMinimo,
      imagen: newProducto.imagen,
      unidad_medida: newProducto.unidadMedida,
      costo_proveedor: newProducto.costoProveedor,
      fecha_vencimiento: newProducto.fechaVencimiento || null,
      ubicacion: newProducto.ubicacion
    });

    if (error) {
      console.error("Error al insertar producto:", error);
      // Optional: rollback state if needed
    }
  },
  updateProducto: async (id, updates) => {
    set((state) => ({
      productos: state.productos.map(p => p.id === id ? { ...p, ...updates } : p)
    }));
    
    const dbUpdates: any = { ...updates };
    if (dbUpdates.stockMinimo !== undefined) {
      dbUpdates.stock_minimo = dbUpdates.stockMinimo;
      delete dbUpdates.stockMinimo;
    }
    if (dbUpdates.unidadMedida !== undefined) {
      dbUpdates.unidad_medida = dbUpdates.unidadMedida;
      delete dbUpdates.unidadMedida;
    }
    if (dbUpdates.costoProveedor !== undefined) {
      dbUpdates.costo_proveedor = dbUpdates.costoProveedor;
      delete dbUpdates.costoProveedor;
    }
    if (dbUpdates.fechaVencimiento !== undefined) {
      dbUpdates.fecha_vencimiento = dbUpdates.fechaVencimiento;
      delete dbUpdates.fechaVencimiento;
    }
    const { error } = await supabase.from('productos').update(dbUpdates).eq('id', id);
    if (error) console.error("Error al actualizar producto en Supabase:", error);
  },
  deleteProducto: async (id) => {
    set((state) => ({ productos: state.productos.filter(p => p.id !== id) }));
    const { error } = await supabase.from('productos').delete().eq('id', id);
    if (error) console.error("Error al eliminar producto de Supabase:", error);
  },
  addMenuItem: async (item) => {
    const id = uuidv4();
    const newItem = { ...item, id };
    set((state) => ({ menuItems: [...state.menuItems, newItem] }));

    const dbDesc = newItem.stock !== undefined ? `[STOCK:${newItem.stock}] ${newItem.descripcion || ''}` : newItem.descripcion;

    const { error } = await supabase.from('menu_items').insert({
      id,
      nombre: newItem.nombre,
      descripcion: dbDesc,
      precio: newItem.precio,
      categoria: newItem.categoria,
      estacion: newItem.estacion,
      imagen: newItem.imagen,
      disponible: newItem.disponible
    });
    if (error) console.error("Error al insertar menu item:", error);
  },
  updateMenuItem: async (id, updates) => {
    const current = get().menuItems.find(m => m.id === id);
    const newStock = updates.stock !== undefined ? updates.stock : (current ? current.stock : undefined);
    const newDesc = updates.descripcion !== undefined ? updates.descripcion : (current ? current.descripcion : '');

    const dbDesc = newStock !== undefined ? `[STOCK:${newStock}] ${newDesc}` : newDesc;

    set((state) => ({
      menuItems: state.menuItems.map(m => m.id === id ? { ...m, ...updates, stock: newStock, descripcion: newDesc } : m)
    }));

    const dbUpdates: any = { ...updates };
    dbUpdates.descripcion = dbDesc;
    delete dbUpdates.stock;

    const { error } = await supabase.from('menu_items').update(dbUpdates).eq('id', id);
    if (error) console.error("Error al actualizar menu item en Supabase:", error);
  },
  deleteMenuItem: async (id) => {
    set((state) => ({ menuItems: state.menuItems.filter(m => m.id !== id) }));
    const { error } = await supabase.from('menu_items').delete().eq('id', id);
    if (error) console.error("Error al eliminar menu item de Supabase:", error);
  },
  closeOrden: async (ordenId, mesaId, metodoPago, propina) => {
    const order = get().ordenes.find(o => o.id === ordenId && o.mesaId === mesaId && o.estado === 'ABIERTA');
    if (!order || !metodoPago || !order.items.some(i => i.estado !== 'CANCELADO')) {
      throw new Error('No hay un pedido cobrable. Actualiza Caja.');
    }
    const now = getBogotaISOString();
    const current = await supabase.from('ordenes').select('*, items:items_orden(*)')
      .eq('id', ordenId).eq('mesa_id', mesaId).eq('estado', 'ABIERTA').single();
    const bill = (o: Orden) => JSON.stringify(o.items.filter(i => i.estado !== 'CANCELADO')
      .map(i => [i.id, i.cantidad, i.precioUnitario]).sort());
    if (current.error || !current.data || bill(mapOrden(current.data)) !== bill(order)) {
      await get().refreshOrdenesYMesas();
      throw new Error('El pedido cambió o no pudo verificarse. Revisa el total en Caja.');
    }
    const payment = await supabase.from('ordenes').update({
      estado: 'CERRADA', metodo_pago: metodoPago, propina: propina || 0, updated_at: now
    }).eq('id', ordenId).eq('mesa_id', mesaId).eq('estado', 'ABIERTA')
      .eq('updated_at', current.data.updated_at).select('id').single();
    if (payment.error || !payment.data) {
      await get().refreshOrdenesYMesas();
      throw new Error('Cierre no confirmado. Verifique estado de orden antes de repetir el cobro.');
    }
    set(state => ({ ordenes: state.ordenes.map(o => o.id === ordenId
      ? { ...o, estado: 'CERRADA', metodoPago, propina, updatedAt: now,
          items: o.items.map(i => i.estado === 'CANCELADO' ? i : { ...i, estado: 'ENTREGADO' }) }
      : o) }));
    // The payment is committed. Never prompt a second charge if housekeeping fails.
    try {
      const delivered = await supabase.from('items_orden').update({ estado: 'ENTREGADO' })
        .in('id', order.items.map(i => i.id)).neq('estado', 'CANCELADO');
      if (delivered.error) throw delivered.error;
    } catch (error) {
      console.error('Pago guardado. No se pudo actualizar la entrega.', error);
    }
    await get().updateMesaEstado(mesaId, 'LIBRE').catch(console.error);
  },
  togglePermiso: async (rol, label) => {
    const state = get();
    const rolPermisos = state.permisos[rol] || [];
    const exists = rolPermisos.includes(label);
    const updated = exists 
      ? rolPermisos.filter(p => p !== label)
      : [...rolPermisos, label];
    
    set((state) => ({
      permisos: {
        ...state.permisos,
        [rol]: updated
      }
    }));

    const { error } = await supabase.from('permisos').upsert({ rol, labels: updated });
    if (error) console.error("Error al guardar permisos en Supabase:", error);
  },
  connectQz: async () => {
    // Lee la lista de impresoras publicada por el servicio Node.js local
    set({ isQzConnecting: true });
    try {
      const { data, error } = await supabase
        .from('configuracion_impresoras')
        .select('available_printers')
        .eq('id', 'default')
        .maybeSingle();

      if (error) throw new Error(error.message);

      const printers: string[] = data?.available_printers || [];
      if (printers.length === 0) {
        throw new Error('El servicio de impresión no reportó impresoras. Asegúrate de que el servicio (iniciar.bat) esté corriendo en la PC con las impresoras.');
      }

      set({ isQzConnected: true, availablePrinters: printers, isQzConnecting: false });
    } catch (e: any) {
      set({ isQzConnected: false, isQzConnecting: false });
      throw e;
    }
  },
  updatePrinterMapping: async (stationId, printerName) => {
    const current = get().printerMappings;
    const updated = { ...current, [stationId]: printerName };
    set({ printerMappings: updated });
    if (typeof window !== 'undefined') {
      localStorage.setItem('printer_mappings', JSON.stringify(updated));
    }
    
    // Guardar en Supabase
    const ip = get().ipServidorImpresion;
    const { error } = await supabase.from('configuracion_impresoras').upsert({
      id: 'default',
      ip_servidor: ip,
      mappings: updated
    });
    if (error) console.error("Error al guardar mappings en Supabase:", error);
  },
  updateIpServidorImpresion: async (ip) => {
    set({ ipServidorImpresion: ip });
    if (typeof window !== 'undefined') {
      localStorage.setItem('ip_servidor_impresion', ip);
    }
    const mappings = get().printerMappings;
    const { error } = await supabase.from('configuracion_impresoras').upsert({
      id: 'default',
      ip_servidor: ip,
      mappings
    });
    if (error) console.error("Error al guardar IP de servidor en Supabase:", error);
  },
  printTicket: async (stationId, data) => {
    const printer = get().printerMappings[stationId];
    if (!printer) {
      throw new Error(`No hay impresora asignada para la estación ${stationId}`);
    }

    // Los strings ESC/POS contienen bytes binarios que JSONB de Postgres rechaza.
    // Concatenamos todo y lo codificamos en base64 antes de insertar.
    const combined = (data as string[]).join('');
    const bytes: number[] = [];
    for (let i = 0; i < combined.length; i++) {
      bytes.push(combined.charCodeAt(i) & 0xFF);
    }
    const base64 = btoa(bytes.map(b => String.fromCharCode(b)).join(''));

    const { error } = await supabase.from('print_queue').insert({
      station_id: stationId,
      printer_name: printer,
      data: base64,
      status: 'pending'
    });

    if (error) {
      throw new Error(`Error al encolar trabajo de impresión: ${error.message}`);
    }
  },
  checkQzConnection: async () => {
    try {
      const { data } = await supabase
        .from('configuracion_impresoras')
        .select('available_printers')
        .eq('id', 'default')
        .maybeSingle();

      const printers: string[] = data?.available_printers || [];
      set({ isQzConnected: printers.length > 0, availablePrinters: printers, isQzConnecting: false });
    } catch (_) {
      set({ isQzConnected: false, isQzConnecting: false });
    }
  },
  fetchGastos: async () => {
    const { data, error } = await supabase.from('gastos').select('*').order('fecha', { ascending: false });
    if (error) {
      console.error("Error al cargar gastos:", {
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint
      });
      return;
    }
    set({ gastos: data || [] });
  },
  addGasto: async (gasto) => {
    const newGasto: Gasto = {
      id: uuidv4(),
      categoria: gasto.categoria,
      descripcion: gasto.descripcion,
      valor: gasto.valor,
      fecha: gasto.fecha
    };
    // Optimistic update
    set(state => ({ gastos: [newGasto, ...state.gastos] }));

    const { error } = await supabase.from('gastos').insert({
      id: newGasto.id,
      categoria: newGasto.categoria,
      descripcion: newGasto.descripcion,
      valor: newGasto.valor,
      fecha: newGasto.fecha
    });

    if (error) {
      console.error("Error al insertar gasto:", {
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint
      });
      // Rollback
      set(state => ({ gastos: state.gastos.filter(g => g.id !== newGasto.id) }));
      throw new Error(error.message || "No se pudo insertar el gasto");
    }
  },
  deleteGasto: async (id) => {
    const prevGastos = get().gastos;
    // Optimistic update
    set(state => ({ gastos: state.gastos.filter(g => g.id !== id) }));

    const { error } = await supabase.from('gastos').delete().eq('id', id);
    if (error) {
      console.error("Error al eliminar gasto:", {
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint
      });
      // Rollback
      set({ gastos: prevGastos });
      throw new Error(error.message || "No se pudo eliminar el gasto");
    }
  },
}));

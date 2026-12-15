import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { create } from 'zustand';

function load(name, imports = {}) {
  const source = readFileSync(new URL('../src/lib/' + name + '.ts', import.meta.url), 'utf8');
  const module = { exports: {} };
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
  }}).outputText;
  runInNewContext(js, { module, exports: module.exports, require: path => imports[path], console: { error() {} } });
  return module.exports;
}

function makeStore(range) {
  const supabase = {
    from(table) {
      assert.equal(table, 'ordenes');
      return { select() { return this; }, order() { return this; }, range };
    },
    removeAllChannels() {}
  };
  const { usePOSStore } = load('store', {
    zustand: { create }, './supabase': { supabase }, './orderItems': load('orderItems')
  });
  usePOSStore.setState({ isInitialized: true });
  return usePOSStore;
}

test('archive pages preserve a concurrent payment and do not run twice', async () => {
  const rows = Array.from({ length: 1201 }, (_, id) => ({ id: String(id), estado: 'CERRADA' }));
  rows[0].estado = 'ABIERTA';
  const offsets = [];
  const store = makeStore((start, end) => {
    offsets.push(start);
    return { data: rows.slice(start, end + 1) };
  });
  store.setState({ ordenes: [rows[0]] });
  const loading = store.getState().loadHistory();
  await store.getState().loadHistory();
  const paid = { id: '0', estado: 'CERRADA', propina: 500 };
  store.setState({ ordenes: [paid] });
  await loading;
  assert.equal(store.getState().historyStatus, 'ready');
  assert.deepEqual(offsets, [0, 400, 800, 1200]);
  assert.equal(store.getState().ordenes.length, 1201);
  assert.equal(store.getState().ordenes.find(o => o.id === '0'), paid);
});

test('an archive error does not publish partial totals and can be retried', async () => {
  let fail = true;
  const store = makeStore(() => fail ? { error: new Error('offline') } : { data: [] });
  await store.getState().loadHistory();
  assert.equal(store.getState().historyStatus, 'error');
  fail = false;
  await store.getState().loadHistory();
  assert.equal(store.getState().historyStatus, 'ready');
});

test('an archive request cannot populate the next session after logout', async () => {
  const store = makeStore(() => ({ data: [{ id: 'old' }] }));
  const loading = store.getState().loadHistory();
  store.getState().logout();
  await loading;
  assert.equal(store.getState().historyStatus, 'idle');
  assert.equal(store.getState().ordenes.length, 0);
});

test('table lookup ignores closed orders and preserves the first open match', () => {
  const { openOrdersByTable } = load('openOrders');
  const active = { mesaId: 1, estado: 'ABIERTA' };
  const result = openOrdersByTable([{ mesaId: 1, estado: 'CERRADA' }, active, { ...active }, { mesaId: 2, estado: 'ANULADA' }]);
  assert.equal(result.size, 1);
  assert.equal(result.get(1), active);
});

test('POS initialization loads open orders without requesting the archive', async () => {
  const calls = [];
  const supabase = {
    from(table) {
      const query = {
        data: [],
        select(fields) { if (table === 'ordenes') calls.push(fields); return this; },
        eq(field, value) {
          if (table === 'ordenes' && field === 'estado' && value === 'ABIERTA') {
            this.data = [{ id: 'current', estado: value }];
          }
          return this;
        },
        lt() { return this; }, gte() { return this; }, limit() { return this; },
        order() { return this; }, maybeSingle() { return { data: null }; }
      };
      return query;
    }
  };
  const { usePOSStore: store } = load('store', {
    zustand: { create }, './supabase': { supabase }, './orderItems': load('orderItems'),
    './dateUtils': load('dateUtils')
  });
  store.setState({ setupRealtime() {}, async refreshCierresDiarios() {} });
  await Promise.all([store.getState().fetchInitialData(), store.getState().fetchInitialData()]);
  assert.equal(store.getState().isInitialized, true);
  assert.equal(store.getState().historyStatus, 'idle');
  assert.equal(store.getState().ordenes[0].id, 'current');
  assert.deepEqual(calls, ['*, items:items_orden(*)']);
});

test('Bogotá midnight changes only the business day and register lock, even with an open order', () => {
  let today = '2026-12-14';
  const { usePOSStore: store } = load('store', {
    zustand: { create }, './dateUtils': { getBogotaDateString: () => today }
  });
  const orders = [{ id: 'open', estado: 'ABIERTA', createdAt: '2026-12-14T20:00:00Z' }];
  const dates = ['2026-12-14'];
  store.setState({ isInitialized: true, fechaOperativa: '2026-11-10', ordenes: orders, cierresDiarios: dates });
  store.getState().syncBusinessDay();
  assert.equal(store.getState().fechaOperativa, today);
  assert.equal(store.getState().isCajaCerrada, true);
  today = '2026-12-15';
  store.getState().syncBusinessDay();
  assert.equal(store.getState().fechaOperativa, today);
  assert.equal(store.getState().isCajaCerrada, false);
  assert.equal(store.getState().ordenes, orders);
  assert.equal(store.getState().cierresDiarios, dates);
  assert.equal(dates.length, 1);
});

function terminal(reply, rpc = async () => ({ error: { code: 'PGRST202' } })) {
  const supabase = {
    rpc,
    from(table) {
      const op = { table, filters: {} };
      const request = {
        select(fields) { op.fields = fields; return this; },
        insert(rows) { op.insert = rows; return this; },
        update(values) { op.update = values; return this; },
        eq(key, value) { op.filters[key] = value; return this; },
        neq() { return this; }, in() { return this; }, limit() { return this; },
        order() { return this; }, single() { return this; },
        then(resolve, reject) { return Promise.resolve().then(() => reply(op)).then(resolve, reject); }
      };
      return request;
    }
  };
  const { usePOSStore: store } = load('store', {
    zustand: { create }, './supabase': { supabase }, './orderItems': load('orderItems'), './dateUtils': load('dateUtils')
  });
  store.setState({ isInitialized: true, mesas: [{ id: 1, estado: 'EN PEDIDO' }] });
  return store;
}

const request = { id: 'a', mesaId: 1, meseroId: 'waiter', estado: 'ABIERTA',
  items: [{ id: 'line', menuItemId: 'food', nombre: 'Arepa', cantidad: 1, precioUnitario: 5000, estado: 'EN PREPARACION' }] };
const persisted = { id: 'a', mesa_id: 1, estado: 'ABIERTA', consecutivo: 42,
  items: [{ id: 'line', menu_item_id: 'food', nombre: 'Arepa', cantidad: 1, precio_unitario: 5000, estado: 'EN PREPARACION' }] };

test('a late empty refresh cannot remove a newly confirmed order or its lines', async () => {
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  const store = terminal(op => {
    if (op.insert) return { error: null };
    if (op.table === 'mesas') return delayed;
    if (op.fields === 'id') return { data: [] };
    return { data: op.filters.id ? persisted : [] };
  });
  const refresh = store.getState().refreshOrdenesYMesas();
  await store.getState().saveComanda(request, true);
  release({ data: [{ id: 1, estado: 'LIBRE' }] });
  await refresh;
  assert.equal(store.getState().ordenes[0].consecutivo, 42);
  assert.equal(store.getState().ordenes[0].items[0].id, 'line');
  assert.equal(load('openOrders').openOrdersByTable(store.getState().ordenes).get(1).id, 'a');
});

test('an insert failure or incomplete receipt stops ticket submission and stock deductions', async () => {
  for (const failInsert of [true, false]) {
    const store = terminal(op => {
      if (op.table === 'items_orden') return failInsert ? { error: { message: 'offline' } } : {};
      if (op.insert) return {};
      return { data: op.filters.id ? { ...persisted, items: [] } : [] };
    });
    let stockWrites = 0;
    store.setState({ async decrementMenuItemStock() { stockWrites++; } });
    await assert.rejects(store.getState().saveComanda(request, true), /offline|no coinciden/);
    assert.equal(stockWrites, 0);
  }
  const page = readFileSync(new URL('../src/app/pedidos/[mesaId]/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /await saveComanda\([\s\S]+?catch \(error\)[\s\S]+?return;[\s\S]+?printKitchenTickets\([\s\S]+?setCart\(\[\]\)/);
});

test('a stale release dialog checks the database even if local order state is empty', async () => {
  const writes = [];
  const store = terminal(op => {
    if (op.update) writes.push(op.table);
    return { data: op.table === 'ordenes' ? [persisted] : [{ id: 1, estado: 'EN PEDIDO' }] };
  });
  await assert.rejects(store.getState().updateMesaEstado(1, 'LIBRE'), /sin pedidos/);
  await assert.rejects(store.getState().updateOrden('a', { estado: 'ANULADA' }), /Solo Caja/);
  assert.deepEqual(writes, []);
  assert.equal(store.getState().ordenes[0].estado, 'ABIERTA');
});

test('failed payment never releases the table or marks items delivered', async () => {
  const writes = [];
  const store = terminal(op => {
    if (op.update) {
      writes.push(op.table);
      return { error: { message: 'offline' } };
    }
    if (op.table === 'mesas') return { data: [{ id: 1, estado: 'EN PEDIDO' }] };
    return { data: op.filters.id ? persisted : [persisted] };
  });
  store.setState({ ordenes: [request] });
  await assert.rejects(store.getState().closeOrden('a', 1, 'EFECTIVO'), /Cierre no confirmado/);
  assert.deepEqual(writes, ['ordenes']);
  assert.equal(store.getState().ordenes[0].estado, 'ABIERTA');
  assert.equal(store.getState().mesas[0].estado, 'EN PEDIDO');
});

test('a stale cancellation sees the delivered state before invoking either RPC', async () => {
  const store = terminal(() => ({ data: { items: [{ id: 'line', cantidad: 3, estado: 'ENTREGADO' }] } }));
  await assert.rejects(store.getState().cancelarItemsOrden('a', [{ id: 'line', cantidad: 1 }]), /entregado/);
  await assert.rejects(store.getState().cancelarItemOrden('a', 'line', 1), /entregado/);
});

test('atomic submission never falls back after an ambiguous server error', async () => {
  const writes = [];
  const store = terminal(op => {
    if (op.insert) writes.push(op.table);
    return { data: [] };
  }, async () => ({ error: { code: 'TIMEOUT', message: 'No response' } }));
  await assert.rejects(store.getState().saveComanda(request, true), /No response/);
  assert.deepEqual(writes, []);
});

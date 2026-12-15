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

test('POS initialization loads open orders and counters without requesting the archive', async () => {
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
  assert.deepEqual(calls, ['*, items:items_orden(*)', 'consecutivo', 'consecutivo']);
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

import type { Orden } from './types';

export function openOrdersByTable(orders: Orden[]) {
  const result = new Map<number, Orden>();
  for (const order of orders) {
    if (order.estado === 'ABIERTA' && !result.has(order.mesaId)) {
      result.set(order.mesaId, order);
    }
  }
  return result;
}

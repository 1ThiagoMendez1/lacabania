import type { Orden, Producto } from './types';
import { getBogotaDateString } from './dateUtils';

// Dashboard activity uses updatedAt even for open orders. The pending-close
// reminder has different rules for orders that span midnight.
export function indexFinancialHistory(orders: Orden[], products: Producto[]) {
  const prices = new Map<string, number>();
  for (const product of products) {
    const key = product.nombre.toLowerCase().trim();
    if (!prices.has(key)) prices.set(key, product.costoProveedor || 0);
  }

  const activity = new Map<string, Orden[]>();
  const closed = new Map<string, Orden[]>();
  const sales = new Map<string, number>();
  const costs = new Map<string, number>();
  const orderCosts = new Map<Orden, number>();
  for (const order of orders) {
    const timestamp = order.updatedAt || order.createdAt;
    const day = timestamp ? getBogotaDateString(new Date(timestamp)) : '';
    if (!activity.has(day)) activity.set(day, []);
    activity.get(day)!.push(order);
    if (order.estado !== 'CERRADA') continue;
    if (!closed.has(day)) closed.set(day, []);
    closed.get(day)!.push(order);
    let sale = 0;
    let cost = 0;
    for (const item of order.items) {
      if (item.estado === 'CANCELADO') continue;
      sale += item.precioUnitario * item.cantidad;
      cost += (prices.get(item.nombre.toLowerCase().trim()) || 0) * item.cantidad;
    }
    orderCosts.set(order, cost);
    sales.set(day, (sales.get(day) || 0) + sale);
    costs.set(day, (costs.get(day) || 0) + cost);
  }
  return { activity, closed, sales, costs, orderCosts };
}

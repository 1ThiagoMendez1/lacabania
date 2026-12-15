import type { Orden } from './types';
import { getBogotaDateString } from './dateUtils';

export function isValidBusinessDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00-05:00`);
  return !Number.isNaN(date.getTime()) && getBogotaDateString(date) === value;
}

export function orderBusinessDate(order: Orden): string {
  const timestamp = order.estado === 'ABIERTA' ? order.createdAt : order.updatedAt || order.createdAt;
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? '' : getBogotaDateString(date);
}

export function hasBlockingOpenOrder(orders: Orden[], date: string, today: string): boolean {
  return orders.some(order => order.estado === 'ABIERTA' &&
    (date === today || orderBusinessDate(order) <= date));
}

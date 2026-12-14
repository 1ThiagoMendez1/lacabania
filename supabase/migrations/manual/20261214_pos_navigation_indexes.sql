-- Ejecutar cada sentencia por separado y fuera de una transacción.
CREATE INDEX CONCURRENTLY IF NOT EXISTS ordenes_created_id_idx
  ON public.ordenes (created_at, id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ordenes_updated_idx
  ON public.ordenes (updated_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ordenes_abiertas_idx
  ON public.ordenes (id) WHERE estado = 'ABIERTA';
CREATE INDEX CONCURRENTLY IF NOT EXISTS ordenes_mesa_consecutivo_idx
  ON public.ordenes (consecutivo DESC) WHERE mesa_id < 101;
CREATE INDEX CONCURRENTLY IF NOT EXISTS ordenes_llevar_consecutivo_idx
  ON public.ordenes (consecutivo DESC) WHERE mesa_id >= 101;

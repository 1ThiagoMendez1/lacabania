-- Protección incremental para la versión que confirma el cobro antes de liberar.
-- No modifica ventas existentes. Ejecutar completo en el SQL Editor de La Cabaña.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.pos_proteger_orden()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.estado = 'ABIERTA' THEN
      -- Serializar dos terminales intentando abrir la misma mesa.
      PERFORM 1 FROM public.mesas WHERE id = NEW.mesa_id FOR UPDATE;
      IF EXISTS (SELECT 1 FROM public.ordenes WHERE mesa_id = NEW.mesa_id AND estado = 'ABIERTA') THEN
        RAISE EXCEPTION 'La mesa ya tiene una orden abierta. Actualiza el pedido.';
      END IF;
      UPDATE public.mesas SET estado = 'EN PEDIDO', mesero_id = NEW.mesero_id WHERE id = NEW.mesa_id;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'No se puede borrar una orden del POS.';
  END IF;
  IF NEW.mesa_id IS DISTINCT FROM OLD.mesa_id THEN
    RAISE EXCEPTION 'No se puede cambiar la mesa de una orden.';
  END IF;
  IF OLD.estado IS DISTINCT FROM NEW.estado THEN
    IF OLD.estado <> 'ABIERTA' OR NEW.estado <> 'CERRADA' OR NEW.metodo_pago IS NULL THEN
      RAISE EXCEPTION 'La orden solo puede cerrarse mediante un cobro en Caja.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.items_orden WHERE orden_id = OLD.id AND estado <> 'CANCELADO') THEN
      RAISE EXCEPTION 'No hay platos para cobrar.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.pos_proteger_mesa()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF NEW.estado IN ('LIBRE','FUERA SERVICIO') AND EXISTS (
    SELECT 1 FROM public.ordenes WHERE mesa_id = OLD.id AND estado = 'ABIERTA'
  ) THEN
    RAISE EXCEPTION 'Mesa con pedido abierto. Cobra en Caja antes de liberar.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.pos_proteger_plato()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'No se puede borrar un plato de una comanda.';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.orden_id IS DISTINCT FROM OLD.orden_id THEN
      RAISE EXCEPTION 'No se puede mover un plato a otra orden.';
    END IF;
    IF OLD.estado = 'ENTREGADO' AND (NEW.estado, NEW.cantidad, NEW.menu_item_id, NEW.precio_unitario)
        IS DISTINCT FROM (OLD.estado, OLD.cantidad, OLD.menu_item_id, OLD.precio_unitario) THEN
      RAISE EXCEPTION 'No se puede modificar un plato entregado.';
    END IF;
    -- Caja puede marcar como entregados los platos al confirmar el pago.
    IF NEW.estado = 'ENTREGADO' AND OLD.estado <> 'CANCELADO'
       AND (NEW.cantidad, NEW.menu_item_id, NEW.precio_unitario)
         IS NOT DISTINCT FROM (OLD.cantidad, OLD.menu_item_id, OLD.precio_unitario) THEN
      RETURN NEW;
    END IF;
  END IF;
  -- El cobro comprueba esta versión para no cerrar un total desactualizado.
  UPDATE public.ordenes SET updated_at = clock_timestamp() WHERE id = NEW.orden_id AND estado = 'ABIERTA';
  IF NOT FOUND THEN RAISE EXCEPTION 'El pedido ya no está abierto.'; END IF;
  RETURN NEW;
END;
$$;

-- Esperar al final de la transacción permite reemplazar el último plato.
CREATE OR REPLACE FUNCTION public.pos_validar_reemplazo()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.items_orden WHERE orden_id = NEW.orden_id AND estado <> 'CANCELADO') THEN
    RAISE EXCEPTION 'El último plato requiere un reemplazo.';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER pos_proteger_orden BEFORE INSERT OR UPDATE OR DELETE ON public.ordenes
FOR EACH ROW EXECUTE FUNCTION public.pos_proteger_orden();
CREATE OR REPLACE TRIGGER pos_proteger_mesa BEFORE UPDATE OF estado ON public.mesas
FOR EACH ROW EXECUTE FUNCTION public.pos_proteger_mesa();
CREATE OR REPLACE TRIGGER pos_proteger_plato BEFORE INSERT OR UPDATE OR DELETE ON public.items_orden
FOR EACH ROW EXECUTE FUNCTION public.pos_proteger_plato();
DROP TRIGGER IF EXISTS pos_validar_reemplazo ON public.items_orden;
CREATE CONSTRAINT TRIGGER pos_validar_reemplazo AFTER UPDATE OF estado ON public.items_orden
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.estado = 'CANCELADO' AND OLD.estado <> 'CANCELADO')
EXECUTE FUNCTION public.pos_validar_reemplazo();
REVOKE ALL ON FUNCTION public.pos_proteger_orden(), public.pos_proteger_mesa(),
  public.pos_proteger_plato(), public.pos_validar_reemplazo() FROM PUBLIC;
-- La primera comanda y todos sus platos se confirman en una transacción.
CREATE OR REPLACE FUNCTION public.pos_crear_comanda(
  p_id uuid, p_mesa integer, p_mesero uuid, p_fecha timestamptz, p_platos jsonb
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_platos IS NULL OR jsonb_typeof(p_platos) <> 'array' OR jsonb_array_length(p_platos) < 1 THEN
    RAISE EXCEPTION 'La comanda no tiene platos.';
  END IF;
  INSERT INTO public.ordenes(id, mesa_id, mesero_id, estado, created_at, updated_at)
    VALUES (p_id, p_mesa, p_mesero, 'ABIERTA', p_fecha, p_fecha);
  INSERT INTO public.items_orden(id, orden_id, menu_item_id, nombre, cantidad, precio_unitario,
    notas, estacion, estado, created_at)
  SELECT i.id, p_id, i.menu_item_id, i.nombre, i.cantidad, i.precio_unitario,
    i.notas, i.estacion, 'EN PREPARACION', p_fecha
  FROM jsonb_populate_recordset(NULL::public.items_orden, p_platos) i;
END;
$$;
REVOKE ALL ON FUNCTION public.pos_crear_comanda(uuid,integer,uuid,timestamptz,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_crear_comanda(uuid,integer,uuid,timestamptz,jsonb) TO anon, authenticated, service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;

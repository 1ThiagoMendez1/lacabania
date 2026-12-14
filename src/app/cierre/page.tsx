"use client"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import { 
  DollarSign, 
  CheckCircle,
  AlertTriangle,
  History,
  Lock,
  ChevronDown,
  ChevronUp,
  Package,
  TrendingUp,
  ClipboardCheck,
  UtensilsCrossed,
  Calculator,
  Receipt,
  Trash2
} from "lucide-react";
import { cn, formatCurrencyInput, parseCurrencyInput } from "@/lib/utils";
import { usePOSStore } from "@/lib/store";
import { formatBogotaDateTime, getBogotaDateString, getBogotaISOString, getBogotaCurrentDate, toBogotaDate } from '@/lib/dateUtils';
import { getPendingCloseDays, hasBlockingOpenOrder, isValidBusinessDate, orderBusinessDate } from "@/lib/dailyClose";
import { supabase } from "@/lib/supabase";
import { useSearchParams } from "next/navigation";
import { Suspense, useState, useEffect, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

export default function CierrePage() {
  return <Suspense fallback={<p className="p-4">Cargando cierre…</p>}><CierreContent /></Suspense>;
}

function CierreContent() {
  const searchParams = useSearchParams();
  const { ordenes, mesas, gastos, isCajaCerrada, setCajaCerrada, user, fechaOperativa, setFechaOperativa, usuarios, addGasto, deleteGasto, cierresDiarios, cierresLoaded, cierresError, refreshCierresDiarios } = usePOSStore();
  const { toast } = useToast();
  const [historialCierres, setHistorialCierres] = useState<any[]>([]);
  const [expandedCloseIdx, setExpandedCloseIdx] = useState<number | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [selectedCierreReport, setSelectedCierreReport] = useState<any | null>(null);
  const [isPreCierreOpen, setIsPreCierreOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState('');
  useEffect(() => {
    const readDate = () => {
      const date = searchParams.get('fecha') || '';
      setSelectedDate(isValidBusinessDate(date) && date <= getBogotaDateString() ? date : '');
    };
    readDate();
  }, [searchParams]);

  const [gastoCategoria, setGastoCategoria] = useState("Insumos");
  const [gastoDescripcion, setGastoDescripcion] = useState("");
  const [gastoValor, setGastoValor] = useState("");

  const handleDeleteGasto = async (id: string) => {
    if (window.confirm('¿Está seguro de eliminar este gasto?')) {
      try {
        await deleteGasto(id);
        toast({ title: "Gasto eliminado", description: "El egreso se eliminó correctamente." });
      } catch (err: any) {
        toast({ variant: "destructive", title: "Error", description: err.message });
      }
    }
  };

  const getCostoAsociado = (orden: any) => {
    return (orden.items || []).filter((item: any) => item.estado !== 'CANCELADO')
      .reduce((sum: number, item: any) => sum + ((item.costoProveedor || 0) * item.cantidad), 0);
  };

  // Funciones de fecha
  function getOrderLocalDateStr(createdAt: string | Date | undefined) {
    if (!createdAt) return "";
    return getBogotaDateString(new Date(createdAt));
  };

  const getFullDateLabel = (dateStr: string) => {
    if (!dateStr) return "";
    const parts = dateStr.split('-');
    if (parts.length !== 3) return dateStr;
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    const date = new Date(year, month, day);
    const daysOfWeek = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
    const months = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    return `${daysOfWeek[date.getDay()]}, ${day} de ${months[date.getMonth()]} de ${year}`;
  };

  // Closing 'Hoy' must use today's Bogotá date, not stale localStorage state.
  const fechaCierreHoy = getBogotaDateString();
  const fechaCierre = selectedDate || fechaCierreHoy;
  const pendingDays = useMemo(() => getPendingCloseDays(ordenes, gastos, cierresDiarios, fechaCierreHoy), [ordenes, gastos, cierresDiarios, fechaCierreHoy]);
  const selectCloseDate = (date: string) => {
    setSelectedDate(date);
    setIsPreCierreOpen(false);
    window.history.replaceState(null, '', `/cierre?fecha=${date}`);
  };

  // Cálculos de ventas
  const ventasCerradas = useMemo(() => ordenes.filter(o =>
    o.estado === 'CERRADA' && 
    orderBusinessDate(o) === fechaCierre
  ), [ordenes, fechaCierre]);
  
  const totalVentasCerradas = ventasCerradas.reduce((acc, o) => 
    acc + o.items.filter(i => i.estado !== 'CANCELADO').reduce((sum, i) => sum + (i.precioUnitario * i.cantidad), 0), 0);
  
  const totalPropinas = ventasCerradas.reduce((acc, o) => {
    return acc + (o.propina || 0);
  }, 0);

  const esperadoEfectivo = ventasCerradas.filter(o => o.metodoPago === 'EFECTIVO').reduce((acc, o) => {
    const sub = o.items.filter(i => i.estado !== 'CANCELADO').reduce((sum, i) => sum + (i.precioUnitario * i.cantidad), 0);
    return acc + sub + (o.propina || 0);
  }, 0);

  const esperadoTarjeta = ventasCerradas.filter(o => o.metodoPago === 'TARJETA').reduce((acc, o) => {
    const sub = o.items.filter(i => i.estado !== 'CANCELADO').reduce((sum, i) => sum + (i.precioUnitario * i.cantidad), 0);
    return acc + sub + (o.propina || 0);
  }, 0);

  const esperadoTransferencia = ventasCerradas.filter(o => o.metodoPago === 'TRANSFERENCIA').reduce((acc, o) => {
    const sub = o.items.filter(i => i.estado !== 'CANCELADO').reduce((sum, i) => sum + (i.precioUnitario * i.cantidad), 0);
    return acc + sub + (o.propina || 0);
  }, 0);

  const granTotalRecaudado = totalVentasCerradas + totalPropinas;

  const ordersToday = useMemo(() => ordenes.filter(o =>
    orderBusinessDate(o) === fechaCierre || getOrderLocalDateStr(o.createdAt) === fechaCierre
  ), [ordenes, fechaCierre]);
  const pedidosAbiertosHoy = ordenes.filter(o => hasBlockingOpenOrder([o], fechaCierre, fechaCierreHoy)).length;
  const totalPedidosHoy = ordersToday.length;

  const totalMesasHoy = ordersToday.filter(o => {
    const m = mesas.find(x => x.id === o.mesaId);
    return m && m.zona !== 'Para Llevar';
  }).length;
  const totalParaLlevarHoy = totalPedidosHoy - totalMesasHoy;
  const pedidosCerradosHoy = ordersToday.filter(o => o.estado === 'CERRADA').length;
  const costoInsumosHoy = ventasCerradas.reduce((sum, o) => sum + getCostoAsociado(o), 0);
  
  const gastosHoy = gastos.filter(g => g.fecha === fechaCierre);
  const otrosCostos = gastosHoy.reduce((sum, g) => sum + g.valor, 0);
  const cierreHoyRegistrado = cierresDiarios.includes(fechaCierre);

  const utilidadHoy = totalVentasCerradas - (costoInsumosHoy + otrosCostos);
  const margenHoy = totalVentasCerradas > 0 ? (utilidadHoy / totalVentasCerradas) * 100 : 0;

  const cargarHistorialCierres = async () => {
    const dbCierres: any[] = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await supabase.from('cierres_diarios').select('*')
        .order('fecha', { ascending: false }).range(offset, offset + 499);
      if (error) throw new Error(error.message);
      dbCierres.push(...(data || []));
      if (!data || data.length < 500) break;
    }
    setHistorialCierres(dbCierres.map(c => ({
      fecha: c.fecha,
      esperadoEfectivo: Number(c.esperado_efectivo || 0),
      esperadoTarjeta: Number(c.esperado_tarjeta || 0),
      esperadoTransferencia: Number(c.esperado_transferencia || 0),
      usuario: usuarios.find(u => u.id === c.creado_por)?.nombre || 'Administrador',
      timestamp: c.created_at, notas: c.notas || '{}',
    })));
    await refreshCierresDiarios();
  };

  useEffect(() => {
    cargarHistorialCierres().catch(error => console.warn('No se pudo cargar el historial de cierres:', error));
  }, [isCajaCerrada, fechaOperativa, usuarios]);

  const handleConfirmarCierre = async () => {
    if (isProcessing) return;
    if (!cierresLoaded || cierresError || fechaCierre > fechaCierreHoy || (totalPedidosHoy === 0 && gastosHoy.length === 0)) {
      toast({ variant: 'destructive', title: 'Cierre no disponible', description: 'Verifica la fecha, la actividad y la conexión antes de cerrar.' });
      return;
    }
    if (historialCierres.some(c => c.fecha === fechaCierre)) {
      toast({ variant: 'destructive', title: 'Día ya cerrado', description: 'Este día ya tiene un cierre registrado.' });
      return;
    }
    if (hasBlockingOpenOrder(ordenes, fechaCierre, fechaCierreHoy)) {
      toast({
        variant: 'destructive',
        title: 'Cierre bloqueado',
        description: 'Aún hay pedidos abiertos. Resuélvelos antes de cerrar el día.',
      });
      return;
    }
    setIsProcessing(true);
    const closureData = {
      fecha: fechaCierre,
      esperadoEfectivo,
      esperadoTarjeta,
      esperadoTransferencia,
      realEfectivo: esperadoEfectivo,
      diferencia: 0,
      notas: '{}',
      usuario: user?.nombre || 'Cajero',
      timestamp: getBogotaISOString()
    };

    try {
      let openOrdersQuery = supabase.from('ordenes').select('id').eq('estado', 'ABIERTA');
      if (fechaCierre < fechaCierreHoy) {
        const end = new Date(`${fechaCierre}T00:00:00-05:00`);
        end.setUTCDate(end.getUTCDate() + 1);
        openOrdersQuery = openOrdersQuery.lt('created_at', end.toISOString());
      }
      const [openOrdersCheck, existingCloseCheck] = await Promise.all([
        openOrdersQuery.limit(1),
        supabase.from('cierres_diarios').select('fecha').eq('fecha', fechaCierre).limit(1)
      ]);
      if (openOrdersCheck.error || existingCloseCheck.error) {
        throw new Error('No se pudo verificar el estado de Caja en el servidor.');
      }
      if ((openOrdersCheck.data || []).length > 0) {
        toast({
          variant: 'destructive',
          title: 'Cierre bloqueado',
          description: 'El servidor detectó una orden abierta. Comprueba Mesas antes de cerrar.'
        });
        return;
      }
      if ((existingCloseCheck.data || []).length > 0) {
        toast({
          variant: 'destructive',
          title: 'Día ya cerrado',
          description: 'El servidor ya tiene registrado un cierre para esta fecha.'
        });
        return;
      }
      const record = {
        fecha: fechaCierre,
        esperado_efectivo: esperadoEfectivo,
        esperado_tarjeta: esperadoTarjeta,
        esperado_transferencia: esperadoTransferencia,
        real_efectivo: esperadoEfectivo,
        diferencia: 0,
        notas: '{}',
        creado_por: user?.id || null
      };
      const initial = await supabase.from('cierres_diarios').insert(record);
      let error = initial.error;
      if (error?.code === '23503' && record.creado_por) {
        const retry = await supabase.from('cierres_diarios')
          .insert({ ...record, creado_por: null });
        error = retry.error;
      }
      if (error) {
        toast({
          variant: 'destructive',
          title: 'Cierre no confirmado',
          description: 'El servidor no confirmó el cierre: ' + error.message,
        });
        return;
      }

      // Do not mark the register closed locally until Supabase confirms success.
      try {
        localStorage.setItem(`cierre_${fechaCierre}`, JSON.stringify(closureData));
      } catch (storageError) {
        console.warn('El cierre fue confirmado en BD pero falló la copia local:', storageError);
      }
      if (fechaCierre === fechaCierreHoy) {
        setFechaOperativa(fechaCierreHoy);
        setCajaCerrada(true);
      }
      window.dispatchEvent(new Event('daily-close-changed'));
      try {
        await cargarHistorialCierres();
      } catch (historyError) {
        console.warn('No se pudo recargar el historial, pero el cierre fue confirmado:', historyError);
      }

      setIsPreCierreOpen(false);
      toast({
        title: 'Cierre Exitoso',
        description: 'La base de datos confirmó el cierre del día.',
      });
    } catch (error) {
      console.error('Error de conexión al cerrar caja:', error);
      toast({
        variant: 'destructive',
        title: 'Cierre no confirmado',
        description: 'No se pudo confirmar el cierre con el servidor. Verifica el estado antes de reintentar.',
      });
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <main className="p-4 md:p-8 animate-fadeIn max-w-5xl mx-auto">
      <header className="mb-8">
        <div className="flex items-center gap-3 mb-2">
          <div className="p-2 bg-primary/10 rounded-lg">
            <Lock className="w-8 h-8 text-primary" />
          </div>
          <h2 className="text-2xl md:text-3xl font-headline text-foreground">Cierre Diario</h2>
        </div>
        <p className="text-sm text-muted-foreground">Revisa y cierra cada fecha con actividad para mantener las cuentas al día.</p>
      </header>

      <section aria-label="Fechas pendientes de cierre" className="mb-6 rounded-2xl border border-border p-4 space-y-3">
        <h3 className="font-bold">Días por cerrar</h3>
        <p className="text-sm text-muted-foreground">Selecciona una fecha para revisar sus ventas y gastos. Cerrar un día anterior conserva la operación de hoy.</p>
        {!cierresLoaded || cierresError ? <p role="status" className="text-sm">{cierresError ? 'No se pudieron comprobar los cierres.' : 'Consultando cierres…'}</p> : <div className="flex flex-wrap gap-2 max-h-64 overflow-y-auto">
          <Button variant={fechaCierre === fechaCierreHoy ? 'default' : 'outline'} onClick={() => selectCloseDate(fechaCierreHoy)}>Hoy · {fechaCierreHoy}</Button>
          {pendingDays.filter(day => day.fecha < fechaCierreHoy).map(day => <Button key={day.fecha} variant={fechaCierre === day.fecha ? 'default' : 'outline'} onClick={() => selectCloseDate(day.fecha)}>
            {day.fecha} · {day.pedidos} pedido(s)
          </Button>)}
        </div>}
      </section>
      {fechaOperativa && fechaOperativa !== getBogotaDateString() && (
        <div role="alert" className="mb-4 rounded-xl border border-amber-500/50 bg-amber-500/10 p-4 flex items-start gap-3 text-amber-500">
          <AlertTriangle className="h-5 w-5 shrink-0" />
          <p className="text-sm">
            Atención: el día operativo es {fechaOperativa}, pero hoy en Colombia es {getBogotaDateString()}.
            Revisa las órdenes pendientes antes de cerrar una fecha anterior.
          </p>
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        
        <div className="lg:col-span-2 space-y-6">
          <Card className="bg-card border-border shadow-xl rounded-[2rem] overflow-hidden">
            <CardHeader className="bg-accent/10 border-b border-border/40 p-6">
              <CardTitle className="text-xl font-headline flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <span className="min-w-0 leading-snug">Cierre: {getFullDateLabel(fechaCierre)}</span>
                {cierreHoyRegistrado ? (
                  <span className="shrink-0 text-xs bg-red-500/20 text-red-500 px-3 py-1 rounded-full border border-red-500/30">CERRADO</span>
                ) : (
                  <span className="shrink-0 text-xs bg-green-500/20 text-green-500 px-3 py-1 rounded-full border border-green-500/30">ABIERTO</span>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-6 space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-card/60 p-4 rounded-2xl border border-border/40 text-center shadow-sm">
                  <span className="text-xs text-muted-foreground uppercase block font-bold mb-1">💳 Tarjeta</span>
                  <span className="text-lg font-black text-foreground">${esperadoTarjeta.toLocaleString('es-CO')}</span>
                </div>
                <div className="bg-card/60 p-4 rounded-2xl border border-border/40 text-center shadow-sm">
                  <span className="text-xs text-muted-foreground uppercase block font-bold mb-1">📲 Transferencia</span>
                  <span className="text-lg font-black text-foreground">${esperadoTransferencia.toLocaleString('es-CO')}</span>
                </div>
                <div className="bg-card/60 p-4 rounded-2xl border border-border/40 text-center shadow-sm">
                  <span className="text-xs text-muted-foreground uppercase block font-bold mb-1">💵 Efectivo</span>
                  <span className="text-lg font-black text-foreground">${esperadoEfectivo.toLocaleString('es-CO')}</span>
                </div>
              </div>

              <div className="flex justify-between items-center bg-primary/10 p-5 rounded-2xl border border-primary/20">
                <span className="text-sm font-bold text-primary uppercase">Total Ventas (Incluye Propina):</span>
                <span className="text-2xl font-black text-primary">${granTotalRecaudado.toLocaleString('es-CO')}</span>
              </div>

              {!cierreHoyRegistrado && (
                <div className="pt-4 border-t border-border/40">
                  {(totalPedidosHoy === 0 && gastosHoy.length === 0) ? (
                    <div className="mb-4 bg-red-500/10 border border-red-500/30 text-red-500 p-4 rounded-2xl flex items-center gap-3">
                      <AlertTriangle className="w-6 h-6 shrink-0" />
                      <p className="text-sm">No se puede realizar el cierre: <strong>No hay movimientos registrados</strong> para este día operativo. Se requiere al menos un pedido o gasto en esta fecha.</p>
                    </div>
                  ) : pedidosAbiertosHoy > 0 ? (
                    <div className="mb-4 bg-amber-500/10 border border-amber-500/30 text-amber-500 p-4 rounded-2xl flex items-center gap-3">
                      <AlertTriangle className="w-6 h-6 animate-pulse shrink-0" />
                      <p className="text-sm">Aún hay {pedidosAbiertosHoy} pedido(s) abiertos. Debes resolverlos antes de cerrar esta fecha.</p>
                    </div>
                  ) : (
                    <div className="mb-4 bg-green-500/10 border border-green-500/30 text-green-500 p-4 rounded-2xl flex items-center gap-3">
                      <CheckCircle className="w-6 h-6 shrink-0" />
                      <p className="text-sm font-bold">Todos los pedidos están cerrados. Listo para cierre.</p>
                    </div>
                  )}

                  <Dialog open={isPreCierreOpen} onOpenChange={setIsPreCierreOpen}>
                    <DialogTrigger asChild>
                      <Button 
                        className="w-full h-14 text-base font-black rounded-2xl shadow-lg hover:shadow-xl transition-all"
                        disabled={isProcessing || !cierresLoaded || !!cierresError || (totalPedidosHoy === 0 && gastosHoy.length === 0) || pedidosAbiertosHoy > 0}
                      >
                        {isProcessing ? "Procesando..." : "Realizar Cierre de Caja 🔒"}
                      </Button>
                    </DialogTrigger>
                    <DialogContent className="max-w-4xl bg-card border-border paper-texture rounded-[2rem] text-foreground max-h-[95vh] overflow-y-auto">
                      <DialogHeader>
                        <div className="flex items-center gap-4 mb-2 border-b border-border/25 pb-3">
                          <div className="p-3 rounded-2xl text-white bg-primary">
                            <Calculator className="w-7 h-7" />
                          </div>
                          <div>
                            <DialogTitle className="text-2xl font-headline tracking-tight flex items-center justify-between gap-4">
                              <span>1. Pre-Cierre — Revisión Automática</span>
                              {typeof window !== 'undefined' && (
                                <span className="text-[12px] uppercase tracking-widest font-mono text-muted-foreground bg-accent/20 border border-border/50 px-3 py-1 rounded-full whitespace-nowrap">
                                  {formatBogotaDateTime(new Date())}
                                </span>
                              )}
                            </DialogTitle>
                            <p className="text-[10px] text-muted-foreground uppercase font-black tracking-widest mt-0.5">
                              Revise el estado de la operación antes de cerrar el día.
                            </p>
                          </div>
                        </div>
                      </DialogHeader>
                      
                      <div className="flex items-center justify-center gap-4 py-4 mb-6 border-b border-border/10">
                        <div className="flex items-center gap-2">
                          <div className="w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs transition-colors bg-primary text-primary-foreground">1</div>
                          <span className="text-xs font-black text-foreground">Pre-cierre</span>
                        </div>
                        <div className="w-12 h-0.5 bg-border" />
                        <div className="flex items-center gap-2">
                          <div className="w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs transition-colors bg-muted text-muted-foreground">2</div>
                          <span className="text-xs font-black text-muted-foreground">Confirmar</span>
                        </div>
                        <div className="w-12 h-0.5 bg-border" />
                        <div className="flex items-center gap-2">
                          <div className="w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs transition-colors bg-muted text-muted-foreground">3</div>
                          <span className="text-xs font-black text-muted-foreground">Listo</span>
                        </div>
                      </div>

                      <div className="space-y-6">
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                          <div className="bg-primary/10 border border-primary/20 p-4 rounded-2xl text-center">
                            <div className="flex justify-center mb-1.5 text-primary"><Package className="w-5 h-5" /></div>
                            <span className="text-[10px] text-primary font-black uppercase tracking-wider block">Pedidos</span>
                            <span className="text-xl font-black text-primary mt-0.5 block">{totalPedidosHoy}</span>
                            <span className="text-[9px] text-primary/80 block font-bold mt-0.5">{totalMesasHoy} Mesas | {totalParaLlevarHoy} Llevar</span>
                          </div>
                          <div className="bg-green-500/10 border border-green-500/20 p-4 rounded-2xl text-center">
                            <div className="flex justify-center mb-1.5 text-green-500"><DollarSign className="w-5 h-5" /></div>
                            <span className="text-[10px] text-green-500 font-black uppercase tracking-wider block">Ingresos</span>
                            <span className="text-xl font-black text-green-500 mt-0.5 block">${totalVentasCerradas.toLocaleString('es-CO')}</span>
                          </div>
                          <div className="bg-orange-500/10 border border-orange-500/20 p-4 rounded-2xl text-center">
                            <div className="flex justify-center mb-1.5 text-amber-600"><TrendingUp className="w-5 h-5" /></div>
                            <span className="text-[10px] text-amber-600 font-black uppercase tracking-wider block">Pagos</span>
                            <span className="text-xl font-black text-amber-600 mt-0.5 block">${(costoInsumosHoy + otrosCostos).toLocaleString('es-CO')}</span>
                          </div>
                          <div className="bg-purple-500/10 border border-purple-500/20 p-4 rounded-2xl text-center">
                            <div className="flex justify-center mb-1.5 text-purple-500"><Calculator className="w-5 h-5" /></div>
                            <span className="text-[10px] text-purple-500 font-black uppercase tracking-wider block">Utilidad</span>
                            <span className="text-xl font-black text-purple-500 mt-0.5 block">${utilidadHoy.toLocaleString('es-CO')}</span>
                          </div>
                        </div>

                        <div className="bg-accent/10 p-4 rounded-[1.5rem] border border-border/30 space-y-3 shadow-inner">
                          <div className="flex items-center gap-2 mb-1">
                            <Receipt className="w-4 h-4 text-primary" />
                            <h4 className="text-xs font-black uppercase tracking-widest text-muted-foreground">Registrar Gasto Rápido</h4>
                          </div>
                          <div className="flex flex-col sm:flex-row gap-2">
                            <select
                              value={gastoCategoria}
                              onChange={(e) => {
                                setGastoCategoria(e.target.value);
                                setGastoDescripcion("");
                              }}
                              className="bg-card border border-border/60 text-foreground font-semibold text-[11px] py-2 px-3 rounded-xl focus:outline-none focus:ring-1 focus:ring-primary h-10 cursor-pointer shrink-0"
                            >
                              <option value="Insumos">Insumos</option>
                              <option value="Servicios">Servicios</option>
                              <option value="Mantenimiento">Mantenimiento</option>
                              <option value="Diversos">Otros</option>
                            </select>
                            <Input
                              placeholder="Descripción (ej. Compra de limones)"
                              value={gastoDescripcion}
                              onChange={(e) => setGastoDescripcion(e.target.value)}
                              className="h-10 text-[11px] rounded-xl bg-card border-border/60 text-foreground flex-1"
                            />
                            <Input
                              placeholder="Valor (ej. 15.000)"
                              value={gastoValor}
                              onChange={(e) => {
                                const parsed = parseCurrencyInput(e.target.value);
                                setGastoValor(parsed > 0 ? formatCurrencyInput(parsed) : "");
                              }}
                              className="h-10 text-[11px] rounded-xl bg-card border-border/60 text-foreground w-full sm:w-[120px] font-bold"
                            />
                            <Button
                              onClick={async (e) => {
                                e.preventDefault();
                                const val = parseCurrencyInput(gastoValor);
                                if (!gastoDescripcion.trim()) return;
                                if (val <= 0) return;
                                try {
                                  await addGasto({
                                    categoria: gastoCategoria,
                                    descripcion: gastoDescripcion.trim(),
                                    valor: val,
                                    fecha: fechaCierre
                                  });
                                  setGastoDescripcion("");
                                  setGastoValor("");
                                  toast({ title: "Gasto agregado", description: "Se registró el gasto exitosamente." });
                                } catch (err: any) {
                                  toast({ variant: "destructive", title: "Error", description: err.message });
                                }
                              }}
                              className="w-full sm:w-auto bg-primary font-bold text-xs h-10 rounded-xl px-4"
                            >
                              Añadir
                            </Button>
                          </div>

                          {/* List of today's expenses inside closure dialog */}
                          <div className="max-h-[120px] overflow-y-auto pr-1 space-y-1 text-xs border-t border-border/20 pt-2">
                            {gastosHoy.length === 0 && (
                              <div className="text-center text-muted-foreground/50 py-2">No hay gastos adicionales en esta fecha</div>
                            )}
                            {gastosHoy.map((g) => (
                              <div key={g.id} className="flex justify-between items-center py-1.5 border-b border-border/5 last:border-0 group">
                                <div className="flex flex-col">
                                  <span className="font-bold text-[10px]">{g.descripcion}</span>
                                  <span className="text-[9px] text-muted-foreground/70 uppercase tracking-widest">{g.categoria}</span>
                                </div>
                                <div className="flex items-center gap-2">
                                  <span className="font-bold text-red-500/90 tabular-nums">-${g.valor.toLocaleString('es-CO')}</span>
                                  <Button 
                                    variant="ghost" 
                                    size="icon" 
                                    className="h-5 w-5 text-red-500 opacity-0 group-hover:opacity-100 transition-opacity"
                                    onClick={(e) => {
                                      e.preventDefault();
                                      handleDeleteGasto(g.id);
                                    }}
                                    title="Eliminar Gasto"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </Button>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-3 bg-card border border-border/40 p-5 rounded-[1.5rem] shadow-inner">
                          <h4 className="text-xs font-black uppercase tracking-widest text-muted-foreground flex items-center gap-1.5 mb-3">
                            <ClipboardCheck className="w-4 h-4 text-primary" /> Checklist de Validaciones
                          </h4>
                          <div className={cn("p-4 rounded-2xl border flex items-center gap-3 transition-all duration-300", pedidosAbiertosHoy > 0 ? "bg-amber-500/5 border-amber-500/20 text-amber-600 dark:text-amber-400" : "bg-green-500/5 border-green-500/20 text-green-600 dark:text-green-400")}>
                            {pedidosAbiertosHoy > 0 ? <AlertTriangle className="w-5 h-5 shrink-0 animate-pulse text-amber-500" /> : <CheckCircle className="w-5 h-5 shrink-0 text-green-500" />}
                            <div>
                              <h5 className="text-xs font-black uppercase tracking-wider">Pedidos con estado final registrado</h5>
                              <p className="text-[10px] opacity-80 mt-0.5">{pedidosCerradosHoy} de {totalPedidosHoy} pedidos finalizados</p>
                            </div>
                          </div>
                          <div className={cn("p-4 rounded-2xl border flex items-center gap-3 transition-all duration-300", pedidosAbiertosHoy > 0 ? "bg-amber-500/5 border-amber-500/20 text-amber-600 dark:text-amber-400" : "bg-green-500/5 border-green-500/20 text-green-600 dark:text-green-400")}>
                            {pedidosAbiertosHoy > 0 ? <AlertTriangle className="w-5 h-5 shrink-0 animate-pulse text-amber-500" /> : <CheckCircle className="w-5 h-5 shrink-0 text-green-500" />}
                            <div>
                              <h5 className="text-xs font-black uppercase tracking-wider">Pedidos aún en cocina o mesa</h5>
                              <p className="text-[10px] opacity-80 mt-0.5">{pedidosAbiertosHoy} pedidos siguen activos</p>
                            </div>
                          </div>
                          <div className={cn("p-4 rounded-2xl border text-xs font-medium transition-all duration-300 mt-2", (totalPedidosHoy === 0 && gastosHoy.length === 0) ? "bg-red-500/10 border-red-500/30 text-red-500" : pedidosAbiertosHoy > 0 ? "bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300" : "bg-green-500/10 border-green-500/30 text-green-800 dark:text-green-300")}>
                            {(totalPedidosHoy === 0 && gastosHoy.length === 0) ? (
                              <p><strong>Error:</strong> No se puede realizar el cierre porque no hay pedidos registrados para el día operativo en curso.</p>
                            ) : pedidosAbiertosHoy > 0 ? (
                              <p><strong>Nota:</strong> Hay items con advertencias. Puede continuar con el cierre, pero se recomienda revisar los puntos señalados.</p>
                            ) : (
                              <p><strong>Excelente:</strong> Todos los pedidos del día se han cerrado con éxito. Listo para arqueo de caja.</p>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                          <div className="space-y-3 bg-card border border-border/40 p-5 rounded-[1.5rem] shadow-inner">
                            <h4 className="text-xs font-black uppercase tracking-widest text-muted-foreground flex items-center gap-1.5 mb-3">
                              <TrendingUp className="w-4 h-4 text-green-500" /> Desglose Detallado de Caja
                            </h4>
                            <div className="space-y-2 text-xs">
                              <div className="flex justify-between items-center py-1.5 border-b border-border/10"><span className="text-muted-foreground font-medium">💵 Ventas en Efectivo:</span><span className="font-bold text-foreground">${esperadoEfectivo.toLocaleString('es-CO')}</span></div>
                              <div className="flex justify-between items-center py-1.5 border-b border-border/10"><span className="text-muted-foreground font-medium">💳 Ventas con Tarjeta:</span><span className="font-bold text-foreground">${esperadoTarjeta.toLocaleString('es-CO')}</span></div>
                              <div className="flex justify-between items-center py-1.5 border-b border-border/10"><span className="text-muted-foreground font-medium">📲 Ventas por Transferencia:</span><span className="font-bold text-foreground">${esperadoTransferencia.toLocaleString('es-CO')}</span></div>
                              <div className="flex justify-between items-center py-1.5 border-b border-border/10"><span className="text-muted-foreground font-medium">💰 Propinas Totales:</span><span className="font-bold text-foreground text-secondary">${totalPropinas.toLocaleString('es-CO')}</span></div>
                            </div>
                          </div>
                          <div className="space-y-3 bg-card border border-border/40 p-5 rounded-[1.5rem] shadow-inner flex flex-col h-[280px]">
                            <h4 className="text-xs font-black uppercase tracking-widest text-muted-foreground flex items-center gap-1.5 shrink-0">
                              <UtensilsCrossed className="w-4 h-4 text-primary" /> Mesas y pedidos de esta fecha
                            </h4>
                            <div className="flex-1 overflow-y-auto pr-1 space-y-2">
                              {ordersToday.length === 0 && <p className="text-xs text-muted-foreground text-center py-10 italic">No hay pedidos registrados en esta fecha.</p>}
                              {ordersToday.map((o) => {
                                const closedMesa = mesas.find(m => m.id === o.mesaId);
                                const label = closedMesa?.zona === 'Para Llevar' ? `Llevar - PLL-${o.consecutivo || (o.mesaId >= 101 ? o.mesaId - 100 : o.mesaId)}` : `Mesa ${o.mesaId}`;
                                const subtotal = o.items.filter(i => i.estado !== 'CANCELADO').reduce((sum, i) => sum + (i.precioUnitario * i.cantidad), 0);
                                const totalOrder = o.estado === 'CERRADA' && orderBusinessDate(o) === fechaCierre ? subtotal + (o.propina || 0) : 0;
                                const waiterName = usuarios.find(u => u.id === o.meseroId)?.nombre || 'Mesero';
                                return (
                                  <div key={o.id} className="p-2.5 bg-background/50 rounded-xl border border-border/30 flex items-center justify-between text-[11px] gap-2 hover:border-primary/20 transition-all duration-200">
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5 font-bold text-foreground"><span className="truncate">{label}</span></div>
                                      <div className="text-[9px] text-muted-foreground mt-0.5 truncate">Atendió: {waiterName}</div>
                                      {o.estado === 'CERRADA' && orderBusinessDate(o) !== fechaCierre && <p className="text-[10px] text-muted-foreground">Cobrado el {orderBusinessDate(o)}</p>}
                                    </div>
                                    <div className="text-right shrink-0">
                                      <div className="font-bold text-foreground">${totalOrder.toLocaleString('es-CO')}</div>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>

                        <div className="flex justify-end gap-3 border-t border-border/40 pt-4">
                          <Button variant="ghost" onClick={() => setIsPreCierreOpen(false)}>Cancelar</Button>
                          <Button 
                            className="font-black"
                            onClick={() => {
                              setIsPreCierreOpen(false);
                              handleConfirmarCierre();
                            }}
                          >
                            Confirmar y Cerrar Día
                          </Button>
                        </div>
                      </div>
                    </DialogContent>
                  </Dialog>
                </div>
              )}
              {cierreHoyRegistrado && user?.rol === 'ADMINISTRADOR' && (
                <div className="pt-4 border-t border-border/40">
                  <div className="mb-4 bg-amber-500/10 border border-amber-500/30 text-amber-500 p-4 rounded-2xl flex items-center gap-3">
                    <AlertTriangle className="w-6 h-6 shrink-0" />
                    <div>
                      <p className="text-sm font-bold">¿Caja cerrada por error?</p>
                      <p className="text-xs">Como administrador, puedes reabrir la caja del día operativo actual. Esto eliminará el reporte de cierre.</p>
                    </div>
                  </div>
                  <Button 
                    variant="destructive"
                    className="w-full h-14 text-base font-black rounded-2xl shadow-lg hover:shadow-xl transition-all"
                    onClick={async () => {
                      if (window.confirm('¿Estás seguro de que deseas REABRIR la caja? Esto eliminará el reporte de cierre de la fecha seleccionada.')) {
                        try {
                          const { error } = await supabase.from('cierres_diarios').delete().eq('fecha', fechaCierre);
                          if (error) throw new Error(error.message);
                          localStorage.removeItem(`cierre_${fechaCierre}`);
                          if (fechaCierre === fechaCierreHoy) setCajaCerrada(false);
                          window.dispatchEvent(new Event('daily-close-changed'));
                          
                          // Recargar para que cambie el UI a abierto
                          window.location.reload();
                        } catch (e: any) {
                          toast({ variant: "destructive", title: "Error", description: e.message });
                        }
                      }
                    }}
                  >
                    Reabrir Caja 🔓
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* LADO DERECHO: HISTORIAL */}
        <div className="lg:col-span-1">
          <Card className="bg-card border-border shadow-xl rounded-[2rem] overflow-hidden h-full">
            <CardHeader className="bg-accent/10 border-b border-border/40 p-5">
              <CardTitle className="text-base font-headline flex items-center gap-2">
                <History className="w-5 h-5 text-primary" />
                Historial de Cierres
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <div className="max-h-[600px] overflow-y-auto p-4 space-y-3">
                {historialCierres.length === 0 ? (
                  <div className="text-center p-8 text-muted-foreground text-sm">
                    No hay cierres registrados.
                  </div>
                ) : (
                  historialCierres.map((cierre, idx) => {
                    const totalCierre = cierre.esperadoEfectivo + cierre.esperadoTarjeta + cierre.esperadoTransferencia;
                    const isExpanded = expandedCloseIdx === idx;
                    
                    return (
                      <div key={idx} className="border border-border/40 rounded-2xl overflow-hidden transition-all bg-background/50 hover:bg-accent/5">
                        <button 
                          onClick={() => setExpandedCloseIdx(isExpanded ? null : idx)}
                          className="w-full p-4 flex justify-between items-center text-left"
                        >
                          <div>
                            <p className="text-xs font-bold text-foreground">{cierre.fecha}</p>
                            <p className="text-[10px] text-muted-foreground uppercase">{cierre.usuario}</p>
                          </div>
                          <div className="flex items-center gap-3">
                            <span className="font-black text-sm text-primary">${totalCierre.toLocaleString('es-CO')}</span>
                            {isExpanded ? <ChevronUp className="w-4 h-4 text-muted-foreground" /> : <ChevronDown className="w-4 h-4 text-muted-foreground" />}
                          </div>
                        </button>
                        
                        {isExpanded && (
                          <div className="px-4 pb-4 pt-0 text-xs border-t border-border/20 mt-1">
                            <div className="grid grid-cols-2 gap-2 mt-3 text-muted-foreground">
                              <div><span className="font-bold block">Efectivo:</span>${cierre.esperadoEfectivo.toLocaleString('es-CO')}</div>
                              <div><span className="font-bold block">Tarjeta:</span>${cierre.esperadoTarjeta.toLocaleString('es-CO')}</div>
                              <div className="col-span-2"><span className="font-bold block">Transf/Nequi:</span>${cierre.esperadoTransferencia.toLocaleString('es-CO')}</div>
                            </div>
                            <div className="mt-3 text-[9px] text-muted-foreground/60 text-right">
                              Cierre registrado: {formatBogotaDateTime(cierre.timestamp)}
                            </div>
                            <div className="mt-3">
                              <Button 
                                variant="outline" 
                                className="w-full text-xs font-bold border-primary text-primary hover:bg-primary hover:text-white"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedCierreReport(cierre);
                                }}
                              >
                                Ver Reporte Detallado
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* REPORTE DE CIERRE DETALLADO MODAL */}
      {selectedCierreReport && (() => {
        let parsedNotas: any = {};
        try {
          parsedNotas = JSON.parse(selectedCierreReport.notas || "{}");
        } catch(e) {}
        
        const reportOtrosCostos = parsedNotas.otrosCostos || 0;
        const textNotas = parsedNotas.textNotas || "";
        
        const ventasDelDia = ordenes.filter(o => 
          o.estado === 'CERRADA' && 
          getOrderLocalDateStr(o.updatedAt || o.createdAt) === selectedCierreReport.fecha
        );
        
        const ingresosTotales = ventasDelDia.reduce((acc, o) => 
          acc + o.items.filter(i => i.estado !== 'CANCELADO').reduce((sum, i) => sum + (i.precioUnitario * i.cantidad), 0), 0);
          
        const costoInsumosDelDia = ventasDelDia.reduce((sum, o) => sum + getCostoAsociado(o), 0);
        const utilidadDelDia = ingresosTotales - (costoInsumosDelDia + reportOtrosCostos);
        const margenDelDia = ingresosTotales > 0 ? (utilidadDelDia / ingresosTotales) * 100 : 0;

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
            <div className="bg-card border border-border w-full max-w-2xl max-h-[95vh] overflow-y-auto rounded-[2rem] paper-texture shadow-2xl relative">
              
              <div className="sticky top-0 bg-card/80 backdrop-blur-md border-b border-border/20 z-10 px-6 py-4 flex justify-between items-center">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-green-600 rounded-xl text-white">
                    <CheckCircle className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="text-xl font-headline tracking-tight">Reporte de Cierre de Caja ({selectedCierreReport.fecha})</h3>
                    <p className="text-[10px] text-muted-foreground uppercase font-black tracking-widest mt-0.5">RESUMEN DE VENTAS Y DIFERENCIAS (SOLO LECTURA)</p>
                  </div>
                </div>
                <button onClick={() => setSelectedCierreReport(null)} className="text-muted-foreground hover:text-foreground">
                  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
              </div>

              <div className="p-6 space-y-6">
                <div className="bg-green-500/10 border-2 border-green-500/30 text-green-400 p-4 rounded-2xl flex items-center gap-3 shadow-md">
                  <CheckCircle className="w-5 h-5 text-green-500 shrink-0" />
                  <div>
                    <h4 className="text-sm font-black uppercase tracking-tight text-white">Ventas Bloqueadas</h4>
                    <p className="text-[10px] font-medium opacity-90 text-muted-foreground">La caja de ese día está oficialmente cerrada.</p>
                  </div>
                </div>

                {/* KPIs Summary Grid */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <div className="bg-primary/5 border border-primary/20 p-4 rounded-2xl text-center">
                    <span className="text-[10px] text-muted-foreground font-black uppercase tracking-wider block">Pedidos</span>
                    <span className="text-lg font-black text-foreground mt-0.5 block">{ventasDelDia.length}</span>
                  </div>
                  <div className="bg-green-500/5 border border-green-500/20 p-4 rounded-2xl text-center">
                    <span className="text-[10px] text-muted-foreground font-black uppercase tracking-wider block">Ingresos</span>
                    <span className="text-lg font-black text-green-500 mt-0.5 block">${ingresosTotales.toLocaleString('es-CO')}</span>
                  </div>
                  <div className="bg-orange-500/5 border border-orange-500/20 p-4 rounded-2xl text-center">
                    <span className="text-[10px] text-muted-foreground font-black uppercase tracking-wider block">Pagos</span>
                    <span className="text-lg font-black text-amber-500 mt-0.5 block">${(costoInsumosDelDia + reportOtrosCostos).toLocaleString('es-CO')}</span>
                  </div>
                  <div className="bg-purple-500/5 border border-purple-500/20 p-4 rounded-2xl text-center">
                    <span className="text-[10px] text-muted-foreground font-black uppercase tracking-wider block">Utilidad</span>
                    <span className="text-lg font-black text-primary mt-0.5 block">${utilidadDelDia.toLocaleString('es-CO')}</span>
                  </div>
                </div>

                {/* Financial Analysis Grid */}
                <div className="bg-gradient-to-br from-green-500/5 to-background/50 border border-green-500/20 p-5 rounded-3xl space-y-4 shadow-sm">
                  <h4 className="text-xs font-black uppercase tracking-widest text-green-400 flex items-center gap-1.5 border-b border-border/10 pb-2">
                    📊 Análisis Financiero Automático
                  </h4>
                  
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div className="bg-card/60 p-3 rounded-xl border border-border/40 text-center">
                      <span className="text-[10px] text-muted-foreground uppercase block font-bold">💳 Datáfono (Tarjeta)</span>
                      <span className="text-sm font-black text-white">${selectedCierreReport.esperadoTarjeta.toLocaleString('es-CO')}</span>
                      <span className="text-[9px] text-muted-foreground block mt-0.5">Subtotal: ${(selectedCierreReport.esperadoTarjeta / 1.10).toLocaleString('es-CO')}</span>
                    </div>
                    <div className="bg-card/60 p-3 rounded-xl border border-border/40 text-center">
                      <span className="text-[10px] text-muted-foreground uppercase block font-bold">📲 Transferencias (Nequi/Davi)</span>
                      <span className="text-sm font-black text-white">${selectedCierreReport.esperadoTransferencia.toLocaleString('es-CO')}</span>
                      <span className="text-[9px] text-muted-foreground block mt-0.5">Subtotal: ${(selectedCierreReport.esperadoTransferencia / 1.10).toLocaleString('es-CO')}</span>
                    </div>
                    <div className="bg-card/60 p-3 rounded-xl border border-border/40 text-center">
                      <span className="text-[10px] text-muted-foreground uppercase block font-bold">💵 Efectivo Esperado</span>
                      <span className="text-sm font-black text-white">${selectedCierreReport.esperadoEfectivo.toLocaleString('es-CO')}</span>
                      <span className="text-[9px] text-muted-foreground block mt-0.5">Subtotal: ${(selectedCierreReport.esperadoEfectivo / 1.10).toLocaleString('es-CO')}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <div className="bg-primary/5 border border-primary/20 p-3 rounded-xl text-center">
                      <span className="text-[10px] text-primary uppercase block font-black">Insumos (Costo Platos)</span>
                      <span className="text-base font-black text-primary">${costoInsumosDelDia.toLocaleString('es-CO')}</span>
                    </div>
                    <div className="bg-green-500/10 border border-green-500/20 p-3 rounded-xl text-center">
                      <span className="text-[10px] text-green-400 uppercase block font-black">Utilidad Neta</span>
                      <span className="text-base font-black text-green-400">${utilidadDelDia.toLocaleString('es-CO')}</span>
                      <span className="text-[9px] text-green-500/80 block mt-0.5">Margen: {margenDelDia.toFixed(1)}%</span>
                    </div>
                  </div>
                </div>

                <div className="space-y-4 bg-accent/20 p-4 rounded-2xl border border-border/50">
                  <div className="flex justify-between items-center text-sm">
                    <span className="font-bold text-muted-foreground">Efectivo Esperado:</span>
                    <span className="font-black">${selectedCierreReport.esperadoEfectivo.toLocaleString('es-CO')}</span>
                  </div>
                </div>

                {textNotas && (
                  <div className="space-y-1">
                    <span className="text-[10px] text-muted-foreground uppercase font-black tracking-widest">Notas o Novedades:</span>
                    <p className="text-xs bg-accent/10 p-3 rounded-xl border border-border/30 italic text-muted-foreground">
                      "{textNotas}"
                    </p>
                  </div>
                )}

                <div className="flex justify-between items-center text-[10px] text-muted-foreground font-mono border-t border-border/30 pt-3">
                  <span>Cerrado por: {selectedCierreReport.usuario}</span>
                  <span>{formatBogotaDateTime(selectedCierreReport.timestamp)}</span>
                </div>

                <div className="pt-2 flex justify-end gap-2 border-border/30">
                  <Button variant="ghost" className="rounded-xl" onClick={() => setSelectedCierreReport(null)}>
                    Cerrar
                  </Button>
                </div>

              </div>
            </div>
          </div>
        );
      })()}

    </main>
  );
}

"use client"

import { usePOSStore } from "@/lib/store";
import { useShallow } from 'zustand/react/shallow';
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { TopHeader } from "@/components/layout/TopHeader";
import { DailyCloseReminder } from "@/components/layout/DailyCloseReminder";
import { WorkspaceChristmasBanner, WorkspaceChristmasEdges } from "@/components/seasonal/WorkspaceChristmas";
import { FloatingDock, ALL_MENU_ITEMS } from "@/components/layout/FloatingDock";

export default function AuthWrapper({ children }: { children: React.ReactNode }) {
  const { user, permisos, isInitialized, fetchInitialData } = usePOSStore(useShallow(state => ({ user: state.user, permisos: state.permisos, isInitialized: state.isInitialized, fetchInitialData: state.fetchInitialData })));
  const pathname = usePathname();
  const router = useRouter();
  const initialError = usePOSStore(state => state.initialError);
  const historyStatus = usePOSStore(state => state.historyStatus);
  const loadHistory = usePOSStore(state => state.loadHistory);
  const needsHistory = ['/dashboard', '/cierre', '/personal'].includes(pathname) || pathname.startsWith('/reportes/');
  const canClose = user?.rol === 'ADMINISTRADOR' || user?.rol === 'CAJERO';

  useEffect(() => {
    if (isInitialized && (needsHistory || canClose)) void loadHistory();
  }, [isInitialized, needsHistory, canClose, loadHistory]);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (user && !isInitialized) {
      fetchInitialData().catch(err => console.error("Error fetching initial data:", err));
    }
  }, [user, isInitialized, fetchInitialData]);

  useEffect(() => {
    if (!user && pathname !== "/login") {
      router.push("/login");
      return;
    }

    if (user && pathname !== "/login") {
      const userPermisos = permisos[user.rol] || [];
      
      const isAllowed = ALL_MENU_ITEMS.some(item => {
        const isExactMatch = pathname === item.href;
        const isSubRoute = pathname.startsWith(item.href + "/");
        const isPedidosRoute = pathname.startsWith("/pedidos/") && item.label === "Mesas";
        
        return (isExactMatch || isSubRoute || isPedidosRoute) && userPermisos.includes(item.label);
      });

      if (!isAllowed && pathname !== "/") {
        const firstAllowedItem = ALL_MENU_ITEMS.find(item => userPermisos.includes(item.label));
        if (firstAllowedItem && pathname !== firstAllowedItem.href) {
          router.push(firstAllowedItem.href);
        }
      }
    }
  }, [user, pathname, router, permisos]);

  useEffect(() => {
    if (typeof window !== 'undefined' && user) {
      const timestampStr = sessionStorage.getItem('session_timestamp');
      if (timestampStr) {
        const timestamp = parseInt(timestampStr, 10);
        const twoHours = 2 * 60 * 60 * 1000;
        if (Date.now() - timestamp >= twoHours) {
          // Log out
          const logout = usePOSStore.getState().logout;
          logout();
          router.push("/login");
        } else {
          // Slide expiration
          sessionStorage.setItem('session_timestamp', Date.now().toString());
        }
      } else {
        sessionStorage.setItem('session_timestamp', Date.now().toString());
      }
    }
  }, [pathname, user, router]);

  if (pathname === "/login") {
    return <>{children}</>;
  }

  if (!mounted) {
    return (
      <div className="min-h-screen w-full bg-background flex items-center justify-center">
        <div className="animate-pulse text-secondary font-headline text-xl flex items-center gap-2">
          <div className="w-4 h-4 rounded-full bg-secondary animate-bounce"></div>
          Validando acceso...
        </div>
      </div>
    );
  }

  if (user && initialError) {
    return <div role="alert" className="p-8">No se pudieron cargar los datos del POS. <button className="underline" onClick={fetchInitialData}>Reintentar</button></div>;
  }

  if (!user || !isInitialized) {
    return (
      <div className="min-h-screen w-full bg-background flex items-center justify-center">
        <div className="animate-pulse text-secondary font-headline text-xl flex items-center gap-2">
          <div className="w-4 h-4 rounded-full bg-secondary animate-bounce"></div>
          Cargando Command Center...
        </div>
      </div>
    );
  }

  return (
    <div className="holiday-app-shell flex flex-col min-h-screen w-full bg-background text-foreground relative isolate">
      <TopHeader />
      <WorkspaceChristmasEdges />
      
      {/* 
        Main content area with top padding to account for fixed TopHeader
        and bottom padding to account for FloatingDock 
      */}
      <main className="holiday-workspace-main relative z-10 flex-1 w-full pt-20 pb-28 md:pb-32 px-4 md:px-8 mx-auto max-w-7xl overflow-x-hidden">
        {canClose && historyStatus === 'ready' && <DailyCloseReminder />}
        {historyStatus === 'error' && (canClose || needsHistory) && (
          <div role="alert">No se pudo cargar el historial para verificar los cierres. <button className="underline" onClick={loadHistory}>Reintentar</button></div>
        )}
        <WorkspaceChristmasBanner />
        <div className="holiday-content">
          {!needsHistory || historyStatus === 'ready' ? children : historyStatus !== 'error' && (
            <p role="status" className="p-8 text-center">Cargando historial de pedidos…</p>
          )}
        </div>
      </main>

      <FloatingDock />
    </div>
  );
}

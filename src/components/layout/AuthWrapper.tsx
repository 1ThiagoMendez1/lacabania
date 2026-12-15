"use client"

import { usePOSStore } from "@/lib/store";
import { useShallow } from 'zustand/react/shallow';
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { TopHeader } from "@/components/layout/TopHeader";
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
  useEffect(() => {
    if (isInitialized && needsHistory) void loadHistory();
  }, [isInitialized, needsHistory, loadHistory]);

  useEffect(() => {
    if (!user || !isInitialized) return;
    const { syncBusinessDay, refreshCierresDiarios } = usePOSStore.getState();
    const refresh = () => {
      syncBusinessDay();
      if (document.visibilityState !== 'hidden') void refreshCierresDiarios();
    };
    // Align with minute boundaries so midnight is not delayed by the mount time.
    let timer: number;
    const schedule = () => {
      timer = window.setTimeout(() => {
        refresh();
        schedule();
      }, 60_000 - Date.now() % 60_000);
    };
    syncBusinessDay();
    schedule();
    window.addEventListener('focus', refresh);
    window.addEventListener('daily-close-changed', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('daily-close-changed', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [user, isInitialized]);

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
        {historyStatus === 'error' && needsHistory && (
          <div role="alert">No se pudo cargar el historial de pedidos. <button className="underline" onClick={loadHistory}>Reintentar</button></div>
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

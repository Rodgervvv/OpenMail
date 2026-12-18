import { Outlet, useLocation } from 'react-router-dom'

import { AppSidebar } from '@/components/app-sidebar'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { SidebarProvider } from '@/components/ui/sidebar'

export function MainLayout(): React.JSX.Element {
  const { pathname } = useLocation()
  const board = pathname.startsWith('/boards/') ? pathname.slice('/boards/'.length) : null
  return (
    <SidebarProvider className="h-svh overflow-hidden">
      <ResizablePanelGroup orientation="horizontal" className="h-full">
        <ResizablePanel id="sidebar" defaultSize="18%" minSize="12%" maxSize="35%">
          <AppSidebar />
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="content" defaultSize="82%" minSize="40%">
          <main
            key={board ?? 'mail'}
            className="isolate h-full w-full overflow-clip [contain:paint]"
          >
            <Outlet />
          </main>
        </ResizablePanel>
      </ResizablePanelGroup>
    </SidebarProvider>
  )
}

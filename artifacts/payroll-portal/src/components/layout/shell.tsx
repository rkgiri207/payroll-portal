import { useEffect, ReactNode } from "react"
import { Link, useLocation } from "wouter"
import { 
  Building2,
  DatabaseBackup,
  Banknote,
  Calculator,
  CalendarDays,
  ChevronDown,
  ClipboardCheck,
  MessageSquare,
  Users,
  ClipboardList,
  FileSpreadsheet,
  FileText,
  Settings, 
  LogOut,
  LayoutDashboard,
  History,
  Menu,
  Monitor,
  Moon,
  Palette,
  Scale,
  Sun,
  UserCog,
} from "lucide-react"
import { useTheme } from "next-themes"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { useLogout, useGetCompanySettings, useGetMe, getGetMeQueryKey } from "@workspace/api-client-react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { CommandPalette } from "@/components/command-palette"
import { unseenFailures, useFailuresSeenAt } from "@/lib/seen"
import { adminGet, type Dashboard } from "@/pages/attendance/api"
import { keys as attendanceKeys } from "@/pages/attendance/use-attendance"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { clearSessionDeadline } from "@/lib/session-expiration"
import { useMe as useAttendanceAccess } from "@/pages/attendance/use-attendance"
import { useCalcMe } from "@/pages/payroll-calc/api"
import { staffPages, useAccess, ViewOnlyContext } from "@/lib/access"
import ChangePassword from "@/pages/users/change-password"

type NavLinkItem = { href: string; label: string; icon: typeof FileText; hint?: string; badge?: number }
type NavGroup = { label: string; icon: typeof FileText; items: NavLinkItem[]; badge?: number }
type NavEntry = NavLinkItem | NavGroup
const isGroup = (e: NavEntry): e is NavGroup => "items" in e

const DASHBOARD_NAV: NavLinkItem = { href: "/", label: "Dashboard", icon: LayoutDashboard }

const PAYROLL_ITEMS: NavLinkItem[] = [
  { href: "/payroll", label: "Upload Payroll", icon: Banknote, hint: "Upload a month's payroll file" },
  { href: "/payroll/history", label: "Payroll History", icon: History, hint: "Past payroll runs" },
  { href: "/payslips", label: "Payslips", icon: FileText, hint: "View and share payslips" },
]

const EMPLOYEES_NAV: NavLinkItem = { href: "/employees", label: "Employees", icon: Users }

const CALC_NAV: NavLinkItem = { href: "/payroll-calc", label: "Payroll Calculator", icon: Calculator, hint: "Work out the month's salaries" }

// Attendance and leave pages are grouped under menus so the bar always fits on one line.
const ATTENDANCE_NAV: NavEntry[] = [
  {
    label: "Attendance", icon: ClipboardCheck,
    items: [
      { href: "/attendance", label: "Today", icon: ClipboardCheck, hint: "Who is in, late or absent" },
      { href: "/attendance/messages", label: "WhatsApp Messages", icon: MessageSquare, hint: "What people sent and our replies" },
      { href: "/attendance/setup", label: "Setup", icon: Settings, hint: "Campuses, shifts, alerts" },
    ],
  },
  {
    label: "Leave", icon: CalendarDays,
    items: [
      { href: "/leave/requests", label: "Leave Requests", icon: ClipboardList, hint: "Approve or reject requests" },
      { href: "/leave/calendar", label: "Holiday Calendar", icon: CalendarDays, hint: "Holidays and weekly offs" },
      { href: "/leave/policies", label: "Leave Policies", icon: Scale, hint: "Leave types and rules" },
      { href: "/leave/reports", label: "Reports", icon: FileSpreadsheet, hint: "Balances and usage" },
    ],
  },
]

// Only the Director sees this item (the page and the server check it again).
const BULK_NAV: NavLinkItem = { href: "/attendance/bulk", label: "Mark all days present", icon: ClipboardCheck, hint: "For days attendance could not be recorded" }

const isActivePath = (location: string, href: string) =>
  location === href || (href === "/payroll" && location.startsWith("/payroll/runs/")) ||
  (href === "/attendance" && location.startsWith("/attendance/employees/"))

export function LayoutShell({ children }: { children: ReactNode }) {
  const [location, setLocation] = useLocation()
  const queryClient = useQueryClient()
  const { theme, setTheme } = useTheme()
  const { data: user, isLoading: isUserLoading, isError: isUserError } = useGetMe()
  const { data: settings } = useGetCompanySettings()
  // A staff login sees only the pages the Director gave it.
  const access = useAccess(Boolean(user))
  const isStaff = Boolean(access.data?.staff)
  // The Attendance menu item appears only when the module is switched on and this user has access.
  const attendanceAccess = useAttendanceAccess()
  // The Payroll Calculator item appears only for a signed-in Director or Admin.
  const calcAccess = useCalcMe()
  // Small counts on the menu for things waiting: shares the home page's data, so it costs nothing extra.
  const waiting = useQuery({
    queryKey: attendanceKeys.dashboardDay(null), enabled: Boolean(attendanceAccess.data) && !access.isLoading && (!isStaff || access.data?.access?.attendanceDashboard === "VIEW"), retry: false, staleTime: 30_000,
    refetchInterval: 60_000, refetchIntervalInBackground: false, queryFn: () => adminGet<Dashboard>("/dashboard"),
  })
  const failuresSeenAt = useFailuresSeenAt()
  const failedReplies = unseenFailures(waiting.data?.alertProblems ?? [], failuresSeenAt, Date.now())
  const pendingRequests = (waiting.data?.leave.pendingLeave ?? 0) + (waiting.data?.leave.pendingPermission ?? 0)
  const isDirector = attendanceAccess.data?.role === "DIRECTOR"
  const withDirectorItems = (entry: NavEntry): NavEntry =>
    isGroup(entry) && entry.label === "Attendance" && isDirector ? { ...entry, items: [...entry.items, BULK_NAV] } : entry
  const withBadges = (entry: NavEntry): NavEntry => {
    if (!isGroup(entry)) return entry
    const items = entry.items.map(i => i.href === "/attendance/messages" ? { ...i, badge: failedReplies } : i.href === "/leave/requests" ? { ...i, badge: pendingRequests } : i)
    return { ...entry, items, badge: items.reduce((n, i) => n + (i.badge ?? 0), 0) }
  }
  const allowed = isStaff ? staffPages(access.data!.access) : []
  const navItems: NavEntry[] = isStaff ? allowed.map(p => ({ href: p.href, label: p.label, icon: p.key === "reports" ? FileSpreadsheet : ClipboardCheck })) : [
    DASHBOARD_NAV,
    { label: "Payroll", icon: Banknote, items: [...PAYROLL_ITEMS, ...(calcAccess.data ? [CALC_NAV] : [])] },
    ...(attendanceAccess.data ? [EMPLOYEES_NAV, ...ATTENDANCE_NAV.map(withDirectorItems).map(withBadges)] : []),
  ]
  const palettePages = navItems.flatMap(e => isGroup(e) ? e.items.map(i => ({ href: i.href, label: i.label, group: e.label })) : [{ href: e.href, label: e.label }])
  
  const logout = useLogout({
    mutation: {
      onSuccess: () => {
        clearSessionDeadline()
        // Nothing this person loaded may be shown to whoever signs in next on this computer.
        queryClient.clear();
        queryClient.setQueryData(getGetMeQueryKey(), null);
        setLocation("/login")
      }
    }
  })

  // If not logged in and we're done checking, redirect
  useEffect(() => {
    if (!isUserLoading && (isUserError || !user) && location !== "/login") {
      setLocation("/login")
    }
  }, [user, isUserLoading, isUserError, location, setLocation])

  const firstPage = allowed[0]?.href
  const mustChange = Boolean(access.data?.mustChangePassword)
  useEffect(() => {
    if (isStaff && !mustChange && location === "/" && firstPage) setLocation(firstPage)
  }, [isStaff, mustChange, location, firstPage, setLocation])

  if (isUserLoading || !user) {
    return null; // Wait for redirect or loading
  }

  const handleLogout = () => {
    clearSessionDeadline()
    logout.mutate()
  }

  const appName = "Payroll Portal"
  const logoUrl = settings?.logoPath ? `/api/storage${settings.logoPath}` : null
  const userInitials = user.name.split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase()

  return (
    <div className="min-h-[100dvh] w-full bg-background p-0 sm:p-4" data-testid="layout-shell">
      <div className="mx-auto min-h-[100dvh] max-w-[1600px] overflow-clip border-border bg-card sm:min-h-[calc(100dvh-2rem)] sm:rounded-lg sm:border sm:shadow-[0_18px_50px_rgba(31,27,61,0.10)]">
        <header className="sticky top-0 z-30 border-b bg-card/95 backdrop-blur-md">
          <div className="flex min-h-16 items-center gap-2 px-3 sm:gap-4 sm:px-6">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0 lg:hidden" aria-label="Open navigation">
                <Menu className="h-5 w-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              <DropdownMenuLabel>Navigation</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {navItems.map((entry) => isGroup(entry) ? (
                <div key={entry.label}>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-xs uppercase tracking-wide text-muted-foreground">{entry.label}</DropdownMenuLabel>
                  {entry.items.map((item) => (
                    <DropdownMenuItem key={item.href} asChild>
                      <Link href={item.href} className="cursor-pointer">
                        <item.icon className="h-4 w-4" />
                        {item.label}
                        {item.badge ? <span className="ml-auto rounded-full bg-red-500 px-1.5 text-[10px] leading-4 text-white">{item.badge}</span> : null}
                      </Link>
                    </DropdownMenuItem>
                  ))}
                </div>
              ) : (
                <DropdownMenuItem key={entry.href} asChild>
                  <Link href={entry.href} className="cursor-pointer">
                    <entry.icon className="h-4 w-4" />
                    {entry.label}
                  </Link>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <Link href="/" className="flex min-w-0 shrink items-center gap-2 font-semibold transition-opacity hover:opacity-80 sm:gap-3" data-testid="link-home">
            {logoUrl ? (
              <img src={logoUrl} alt="" className="hidden h-9 w-9 rounded-md object-contain sm:block" />
            ) : (
              <span className="hidden h-9 w-9 place-items-center rounded-md bg-primary text-primary-foreground sm:grid"><Building2 className="h-5 w-5" /></span>
            )}
            <span className="truncate text-sm sm:text-base">{appName}</span>
          </Link>

          <nav className="hidden min-w-0 flex-1 items-stretch justify-start gap-0.5 self-stretch lg:flex">
          {navItems.map((entry) => {
            const linkClass = (active: boolean) => cn(
              "flex items-center gap-2 whitespace-nowrap border-b-2 px-3.5 text-sm font-medium transition-colors duration-150 outline-none focus-visible:bg-accent",
              active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )
            const iconClass = (active: boolean) => cn("h-4 w-4", active && "text-primary")
            if (isGroup(entry)) {
              const active = entry.items.some(i => isActivePath(location, i.href))
              return (
                <DropdownMenu key={entry.label}>
                  <DropdownMenuTrigger asChild>
                    <button type="button" className={linkClass(active)} data-testid={`nav-group-${entry.label.toLowerCase()}`}>
                      <entry.icon className={iconClass(active)} />
                      {entry.label}
                      {entry.badge ? <span className="rounded-full bg-red-500 px-1.5 text-[10px] leading-4 text-white" data-testid={`badge-${entry.label.toLowerCase()}`}>{entry.badge}</span> : null}
                      <ChevronDown className="h-3 w-3 opacity-70" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-64 p-1.5">
                    {entry.items.map((item) => {
                      const here = isActivePath(location, item.href)
                      return (
                        <DropdownMenuItem key={item.href} asChild className={cn("rounded-md py-2", here && "bg-primary/10")}>
                          <Link href={item.href} className="cursor-pointer items-start gap-3" data-testid={`nav-item-${item.label.toLowerCase().replace(/\s+/g, '-')}`}>
                            <item.icon className={cn("mt-0.5 h-4 w-4", here ? "text-primary" : "text-muted-foreground")} />
                            <span className="flex flex-col leading-tight">
                              <span className={cn("flex items-center gap-2 text-sm", here && "font-semibold")}>{item.label}{item.badge ? <span className="rounded-full bg-red-500 px-1.5 text-[10px] leading-4 text-white">{item.badge}</span> : null}</span>
                              {item.hint && <span className="text-xs text-muted-foreground">{item.hint}</span>}
                            </span>
                          </Link>
                        </DropdownMenuItem>
                      )
                    })}
                  </DropdownMenuContent>
                </DropdownMenu>
              )
            }
            const active = isActivePath(location, entry.href)
            return (
              <Link
                key={entry.href}
                href={entry.href}
                data-testid={`nav-item-${entry.label.toLowerCase().replace(/\s+/g, '-')}`}
                className={linkClass(active)}
              >
                <entry.icon className={iconClass(active)} />
                {entry.label}
              </Link>
            )
          })}
          </nav>

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <CommandPalette pages={palettePages} canSearchPeople={Boolean(attendanceAccess.data) && !isStaff} />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="h-10 w-10 rounded-full" aria-label="Account menu" data-testid="profile-menu-trigger">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-secondary text-xs font-bold text-secondary-foreground">
                    {userInitials}
                  </span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuLabel className="font-normal">
                  <span className="block font-semibold">{user.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{user.email}</span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {!isStaff && (
                  <DropdownMenuItem asChild>
                    <Link href="/settings" className="cursor-pointer" data-testid="nav-item-settings">
                      <Settings className="h-4 w-4" />
                      Settings
                    </Link>
                  </DropdownMenuItem>
                )}
                {access.data?.canManageUsers && (
                  <DropdownMenuItem asChild>
                    <Link href="/users" className="cursor-pointer" data-testid="nav-item-users">
                      <UserCog className="h-4 w-4" />
                      Users &amp; access
                    </Link>
                  </DropdownMenuItem>
                )}
                {access.data?.canManageUsers && (
                  <DropdownMenuItem asChild>
                    <Link href="/backups" className="cursor-pointer" data-testid="nav-item-backups">
                      <DatabaseBackup className="h-4 w-4" />
                      Backups
                    </Link>
                  </DropdownMenuItem>
                )}
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <Palette className="h-4 w-4" />
                    Appearance
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-44">
                    <DropdownMenuRadioGroup value={theme ?? 'system'} onValueChange={setTheme}>
                      <DropdownMenuRadioItem value="light"><Sun />Light</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="dark"><Moon />Dark</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="system"><Monitor />System</DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={handleLogout}
                  disabled={logout.isPending}
                  className="text-destructive focus:text-destructive"
                  data-testid="button-logout"
                >
                  <LogOut className="h-4 w-4" />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          </div>
        </header>

        <main>
        <div className="mx-auto w-full max-w-7xl p-4 sm:p-6 lg:p-8">
          {access.isLoading ? null
            : mustChange ? <ChangePassword />
              : isStaff && !allowed.some(p => p.href === location)
                ? <p className="py-16 text-center text-sm text-muted-foreground" data-testid="no-access">{allowed.length === 0 ? "No pages have been given to this login yet. Please ask the Director." : "You do not have access to this page. Use the menu above."}</p>
                : <ViewOnlyContext.Provider value={isStaff}>{children}</ViewOnlyContext.Provider>}
        </div>
        </main>
      </div>
    </div>
  )
}

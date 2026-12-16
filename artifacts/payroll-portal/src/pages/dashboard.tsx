import * as React from "react"
import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "wouter"
import { Activity, ArrowRight, Banknote, ChevronRight, ClipboardCheck, CloudRain, FileText, MessageSquare, Upload, Users } from "lucide-react"
import { useGetDashboardStats } from "@workspace/api-client-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { PageHeader } from "@/components/page-header"
import { BackupWarning } from "@/pages/backups/backup-warning"
import { unseenFailures, useFailuresSeenAt } from "@/lib/seen"
import { cn, formatDate } from "@/lib/utils"
import { adminGet, todayIst, type Dashboard, type UnmarkedEmployee } from "@/pages/attendance/api"
import { formatTime } from "@/pages/attendance/dashboard-helpers"
import { attendanceSegments, campusRate, permissionActive, istMinutes } from "@/pages/attendance/dashboard-stats"
import { permissionRange } from "@/pages/attendance/dashboard-stats"
import { keys as attendanceKeys, useMe as useAttendanceAccess } from "@/pages/attendance/use-attendance"
import { calcGet, calcKeys, useCalcMe, type BankRow, type DraftListItem, type DraftView } from "@/pages/payroll-calc/api"
import { monthLabel, previousMonth, rupees } from "@/pages/payroll-calc/helpers"
import { attentionItems, campusPeople, comingUp, greeting, halfDayLeave, PAYROLL_STEPS, payrollStepIndex, type AttentionItem, type ComingRow, type UpcomingHoliday } from "@/pages/home/home-helpers"
import { DeclareDayDialog } from "@/pages/home/declare-day-dialog"
import { serviceEndsThisMonth } from "@/lib/service-end"

const TONE: Record<AttentionItem["tone"], string> = {
  hot: "border-red-500/50 bg-red-500/10",
  warm: "border-amber-500/45 bg-amber-500/10",
  calm: "border-border bg-muted/30",
}

export function AttentionStrip({ items }: { items: AttentionItem[] }) {
  return (
    <Card data-testid="attention">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Needs your attention</CardTitle>
        <p className="text-xs text-muted-foreground">Only things waiting for someone to act. Click one to go straight to it.</p>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="attention-clear">Nothing is waiting. Everything is up to date.</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            {items.map(i => (
              <Link key={i.key} href={i.href} className={cn("block rounded-lg border p-3 transition-colors hover:bg-muted/50", TONE[i.tone])} data-testid={`attention-${i.key}`}>
                <span className="block text-2xl font-bold leading-none">{i.count}</span>
                <span className="mt-1 block text-xs text-muted-foreground">{i.label}</span>
                <span className="mt-1 block text-xs text-primary">{i.action} &rarr;</span>
              </Link>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

/** One campus row that opens to show who is late and who has not checked in. */
export function CampusRow({ campus, dash, unmarked, startOpen = false }: { campus: Dashboard["campuses"][number]; dash: Dashboard; unmarked: UnmarkedEmployee[]; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen)
  const rate = campusRate(campus)
  const people = campusPeople(campus.campusName, dash.feed, unmarked)
  const onHalfLeave = halfDayLeave(campus.campusName, dash.leave?.onLeave ?? [])
  return (
    <div className="border-t first:border-t-0" data-testid="campus-row">
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)} className="flex w-full items-center gap-3 rounded-md px-1 py-2.5 text-left hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRight className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{campus.campusName}</span>
          <span className="block text-xs text-muted-foreground">
            {campus.present} of {campus.expected} in{campus.late > 0 ? ` · ${campus.late} late` : ""}{campus.unmarked > 0 ? ` · ${campus.unmarked} not marked` : ""}
          </span>
        </span>
        {rate !== null && <Badge variant={rate >= 90 ? "success" : rate >= 75 ? "warning" : "destructive"}>{rate}%</Badge>}
      </button>
      {open && (
        <div className="space-y-3 pb-3 pl-8 pr-1" data-testid="campus-people">
          <div>
            <p className="mb-1 flex items-center gap-2 text-xs font-semibold"><span className="h-2 w-2 rounded-full bg-amber-500" />Late today ({people.late.length})</p>
            {people.late.length === 0 && <p className="text-xs text-muted-foreground">Nobody is late.</p>}
            {people.late.map(p => (
              <div key={p.id} className="mb-1 flex justify-between gap-3 rounded-md bg-muted/40 px-3 py-1.5 text-sm">
                <span>{p.name}</span>
                <span className="text-right text-xs text-muted-foreground">Came in {formatTime(p.at)}{p.minutes ? <span className="block text-amber-500">{p.minutes} min late</span> : null}</span>
              </div>
            ))}
          </div>
          {onHalfLeave.length > 0 && (
            <div data-testid="campus-half-leave">
              <p className="mb-1 flex items-center gap-2 text-xs font-semibold"><span className="h-2 w-2 rounded-full bg-sky-500" />On half-day leave ({onHalfLeave.length})</p>
              {onHalfLeave.map(p => (
                <div key={p.id} className="mb-1 flex justify-between gap-3 rounded-md bg-muted/40 px-3 py-1.5 text-sm">
                  <span>{p.name}</span><span className="text-xs text-sky-500">{p.label}</span>
                </div>
              ))}
            </div>
          )}
          <div>
            <p className="mb-1 flex items-center gap-2 text-xs font-semibold"><span className="h-2 w-2 rounded-full bg-red-500" />Not marked yet ({people.unmarked.length})</p>
            {people.unmarked.length === 0 && <p className="text-xs text-muted-foreground">Everyone expected has checked in.</p>}
            {people.unmarked.map(p => (
              <div key={p.id} className="mb-1 flex justify-between gap-3 rounded-md bg-muted/40 px-3 py-1.5 text-sm">
                <span>{p.name}</span><span className="text-xs text-muted-foreground">{p.code}</span>
              </div>
            ))}
          </div>
          <Link href="/attendance" className="text-xs text-primary hover:underline">Open the full list on the Attendance page &rarr;</Link>
        </div>
      )}
    </div>
  )
}

export function AttendanceCard({ dash, unmarked }: { dash: Dashboard; unmarked: UnmarkedEmployee[] }) {
  const s = dash.summary
  const { segments } = attendanceSegments(s)
  const color: Record<string, string> = { onTime: "bg-emerald-500", late: "bg-amber-500", unmarked: "bg-red-500", onLeave: "bg-sky-500" }
  const text: Record<string, string> = { onTime: "text-emerald-500", late: "text-amber-500", unmarked: "text-red-500", onLeave: "text-sky-500" }
  const big = [
    { key: "onTime", label: "Checked in", value: Math.max(s.present - s.late, 0) + s.late },
    { key: "late", label: "Late", value: s.late },
    { key: "unmarked", label: "Not marked", value: s.unmarked },
    { key: "onLeave", label: "On leave", value: s.onLeave },
  ]
  return (
    <Card className="h-full" data-testid="home-attendance">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base">Attendance today</CardTitle>
          <Link href="/attendance" className="text-xs text-primary hover:underline">Open &rarr;</Link>
        </div>
        <p className="text-xs text-muted-foreground">Live. Updates as people check in.</p>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-4 gap-2">
          {big.map(b => (<div key={b.key}><span className={cn("block text-2xl font-bold leading-none", text[b.key])}>{b.value}</span><span className="text-xs text-muted-foreground">{b.label}</span></div>))}
        </div>
        <div className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-muted" role="img" aria-label="Attendance split">
          {segments.filter(x => x.value > 0).map(x => <span key={x.key} className={color[x.key]} style={{ width: `${x.percent}%` }} />)}
        </div>
        <div className="mt-3">
          {dash.campuses.length === 0 && <p className="text-sm text-muted-foreground">No campuses are set up yet.</p>}
          {dash.campuses.map((c, i) => <CampusRow key={c.campusId} campus={c} dash={dash} unmarked={unmarked} startOpen={dash.campuses.length === 1 && i === 0 && false} />)}
        </div>
      </CardContent>
    </Card>
  )
}

export function PayrollCard({ month, year, draft, view, salariesSet, finalised, stats }: {
  month: number; year: number; draft: DraftListItem | null; view?: DraftView; salariesSet: boolean; finalised: DraftListItem | null
  stats?: { totalEmployees?: number; payrollRuns?: number; payslipsGenerated?: number }
}) {
  const idx = payrollStepIndex(draft ?? finalised, salariesSet)
  const t = view?.totals
  return (
    <Card className="h-full" data-testid="home-payroll">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base">Payroll: {monthLabel(month, year)}</CardTitle>
          <Link href="/payroll-calc" className="text-xs text-primary hover:underline">Open &rarr;</Link>
        </div>
        <p className="text-xs text-muted-foreground">Where this month&apos;s salaries stand.</p>
      </CardHeader>
      <CardContent>
        <ol className="mb-4 flex" aria-label="Payroll steps">
          {PAYROLL_STEPS.map((s, i) => (
            <li key={s.key} className={cn("relative flex-1 text-center text-[11px] text-muted-foreground", i < idx && "text-foreground", i === idx && "font-semibold text-foreground")} aria-current={i === idx ? "step" : undefined}>
              <span className={cn("relative z-10 mx-auto mb-1.5 block h-3.5 w-3.5 rounded-full border-2 bg-card", i < idx && "border-emerald-500 bg-emerald-500", i === idx && "border-primary bg-primary/20")} />
              {i < PAYROLL_STEPS.length - 1 && <span className={cn("absolute left-1/2 top-[6px] h-0.5 w-full bg-border", i < idx && "bg-emerald-500")} />}
              {s.label}
            </li>
          ))}
        </ol>
        {t ? (
          <div className="space-y-2 text-sm">
            <div className="flex justify-between border-t pt-2"><span>People on the sheet</span><b>{t.people}</b></div>
            <div className="flex justify-between border-t pt-2"><span>Net pay{(t.extras ?? 0) > 0 && <span className="block text-xs text-muted-foreground">plus extra earnings ₹{rupees(t.extras ?? 0)}</span>}</span><b>₹{rupees(t.net)}</b></div>
          </div>
        ) : (
          <p className="border-t pt-2 text-sm text-muted-foreground">{finalised ? "This month is finalised." : "No sheet for this month yet."} <Link href="/payroll-calc" className="text-primary hover:underline">{finalised ? "View it" : "Make the sheet"} &rarr;</Link></p>
        )}
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 border-t pt-2 text-xs text-muted-foreground">
          <span><b className="mr-1 text-sm text-foreground">{stats?.totalEmployees ?? 0}</b>employees</span>
          <span><b className="mr-1 text-sm text-foreground">{stats?.payrollRuns ?? 0}</b>runs</span>
          <span><b className="mr-1 text-sm text-foreground">{stats?.payslipsGenerated ?? 0}</b>payslips</span>
        </div>
      </CardContent>
    </Card>
  )
}

export function LeaveToday({ dash }: { dash: Dashboard }) {
  const now = istMinutes(dash.serverTime)
  const rows = [
    ...dash.leave.onLeave.map(l => ({ id: `l${l.employeeId}`, name: l.employeeName, note: `${l.leaveType}${l.halfDay ? " (half day)" : ""}, until ${l.endDate}`, pill: "Leave" })),
    ...dash.leave.permissionsToday.map(p => ({ id: `p${p.employeeId}`, name: p.employeeName, note: `Permission ${permissionRange(p)}`, pill: permissionActive(p, now) ? "Away now" : "Later" })),
  ]
  return (
    <Card className="h-full" data-testid="home-leave">
      <CardHeader className="pb-2"><CardTitle className="text-base">On leave and away today</CardTitle></CardHeader>
      <CardContent>
        {rows.length === 0 && <p className="text-sm text-muted-foreground">Nobody is on leave or away.</p>}
        {rows.slice(0, 6).map(r => (
          <div key={r.id} className="flex items-start justify-between gap-2 border-t py-2 first:border-t-0 text-sm">
            <div><div>{r.name}</div><div className="text-xs text-muted-foreground">{r.note}</div></div>
            <Badge variant={r.pill === "Away now" ? "warning" : "secondary"}>{r.pill}</Badge>
          </div>
        ))}
        {rows.length > 6 && <Link href="/attendance" className="text-xs text-primary hover:underline">and {rows.length - 6} more &rarr;</Link>}
      </CardContent>
    </Card>
  )
}

export function ComingUpCard({ rows }: { rows: ComingRow[] }) {
  return (
    <Card className="h-full" data-testid="home-coming-up">
      <CardHeader className="pb-2"><CardTitle className="text-base">Coming up</CardTitle><p className="text-xs text-muted-foreground">Next 14 days.</p></CardHeader>
      <CardContent>
        {rows.length === 0 && <p className="text-sm text-muted-foreground">Nothing coming up. No holidays, no new leave, and nothing to finish.</p>}
        {rows.map(r => (
          <Link key={r.key} href={r.href} className="flex items-start justify-between gap-2 border-t py-2 text-sm first:border-t-0 hover:bg-muted/40">
            <div><div>{r.title}</div><div className="text-xs text-muted-foreground">{r.when}</div></div>
            <Badge variant={r.tone === "warn" ? "warning" : "secondary"}>{r.pill}</Badge>
          </Link>
        ))}
      </CardContent>
    </Card>
  )
}

export function QuickActions({ showPayroll, showAttendance }: { showPayroll: boolean; showAttendance: boolean }) {
  const links = [
    ...(showPayroll ? [{ href: "/payroll-calc", label: "Payroll calculator", icon: Banknote }, { href: "/payroll", label: "Upload payroll", icon: Upload }] : []),
    { href: "/payslips", label: "Payslips", icon: FileText },
    ...(showAttendance ? [{ href: "/attendance/messages", label: "WhatsApp messages", icon: MessageSquare }, { href: "/employees", label: "Employees", icon: Users }, { href: "/leave/requests", label: "Leave requests", icon: ClipboardCheck }] : []),
  ]
  return (
    <Card className="h-full" data-testid="home-quick">
      <CardHeader className="pb-2"><CardTitle className="text-base">Quick actions</CardTitle></CardHeader>
      <CardContent className="grid grid-cols-2 gap-2">
        {links.map(l => (
          <Button key={l.href} asChild variant="outline" className="h-auto min-h-10 min-w-0 justify-start whitespace-normal py-2 text-left"><Link href={l.href}><l.icon className="mr-2 h-4 w-4 shrink-0" /><span className="min-w-0 leading-tight">{l.label}</span></Link></Button>
        ))}
      </CardContent>
    </Card>
  )
}

export default function DashboardPage() {
  const { data: stats, isLoading } = useGetDashboardStats()
  const attendance = useAttendanceAccess()
  const calc = useCalcMe()
  const [declaring, setDeclaring] = useState(false)
  const hasAttendance = Boolean(attendance.data)
  const isDirector = calc.data?.role === "DIRECTOR"
  const hasCalc = Boolean(calc.data)

  const dash = useQuery({ queryKey: attendanceKeys.dashboardDay(null), enabled: hasAttendance, retry: false, refetchInterval: 30_000, refetchIntervalInBackground: false, queryFn: () => adminGet<Dashboard>("/dashboard") })
  const unmarked = useQuery({ queryKey: attendanceKeys.unmarked, enabled: hasAttendance, retry: false, refetchInterval: 30_000, refetchIntervalInBackground: false, queryFn: () => adminGet<{ workDate: string; unmarked: UnmarkedEmployee[] }>("/unmarked") })

  const { month, year } = previousMonth(new Date())
  const drafts = useQuery({ queryKey: calcKeys.drafts, enabled: hasCalc, retry: false, queryFn: async () => (await calcGet<{ drafts: DraftListItem[] }>("/drafts")).drafts })
  const open = drafts.data?.find(d => d.payMonth === month && d.payYear === year && d.status === "DRAFT") ?? null
  const finalised = drafts.data?.find(d => d.payMonth === month && d.payYear === year && d.status === "FINALISED") ?? null
  const view = useQuery({ queryKey: calcKeys.draft((open ?? finalised)?.id ?? 0), enabled: Boolean(open ?? finalised), retry: false, queryFn: () => calcGet<DraftView>(`/drafts/${(open ?? finalised)!.id}`) })
  const salary = useQuery({ queryKey: calcKeys.salary, enabled: hasCalc, retry: false, queryFn: async () => (await calcGet<{ rows: { monthlyGross: number | null }[] }>("/salary")).rows })
  const bank = useQuery({ queryKey: ["payroll-calc", "bank"], enabled: isDirector, retry: false, queryFn: async () => (await calcGet<{ rows: BankRow[] }>("/bank")).rows })

  const upcoming = useQuery({ queryKey: ["leave", "calendar", "upcoming"], enabled: hasAttendance, retry: false, staleTime: 5 * 60_000, queryFn: () => adminGet<{ today: string; holidays: UpcomingHoliday[] }>("/leave/calendar/upcoming") })

  const failuresSeenAt = useFailuresSeenAt()
  const d = dash.data
  const showComing = Boolean((hasAttendance && d) || hasCalc)
  const coming = comingUp({
    today: d?.workDate ?? upcoming.data?.today ?? todayIst(),
    holidays: upcoming.data?.holidays ?? [],
    leaves: d?.leave.calendar.items.map(i => ({ employeeId: i.employeeId, employeeName: i.employeeName, startDate: i.startDate, endDate: i.endDate, dayMode: i.dayMode })) ?? [],
    payroll: hasCalc && drafts.data ? { monthName: monthLabel(month, year).split(" ")[0] ?? "", finalised: Boolean(finalised) } : null,
  })
  const items = attentionItems({
    pendingLeave: d?.leave.pendingLeave, pendingPermission: d?.leave.pendingPermission, pendingReview: d?.summary.pendingReview,
    openExceptions: d?.summary.openExceptions, failedReplies: unseenFailures(d?.alertProblems ?? [], failuresSeenAt, Date.now()),
    bankMissing: bank.data ? bank.data.filter(r => !r.accountLast4).length : null, draftOpen: hasCalc ? Boolean(open) : null,
  })
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Asia/Kolkata" }).format(new Date())) % 24
  const today = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" }).format(new Date())

  return (
    <div className="space-y-6" data-testid="page-dashboard">
      <PageHeader title={greeting(hour)} subtitle={`${today} · everything in one place`}
        actions={
          <div className="flex flex-wrap gap-2">
            {attendance.data?.role === "DIRECTOR" && <Button variant="outline" onClick={() => setDeclaring(true)} data-testid="declare-day"><CloudRain className="mr-2 h-4 w-4" />Emergency holiday / working day</Button>}
            {hasCalc && <Button asChild><Link href="/payroll-calc"><Banknote className="mr-2 h-4 w-4" />Open payroll calculator</Link></Button>}
          </div>
        } />
      {declaring && <DeclareDayDialog onClose={() => setDeclaring(false)} />}
      <BackupWarning />

      {attendance.data?.role === "DIRECTOR" && serviceEndsThisMonth(todayIst()) && (
        <div className="rounded-lg border border-amber-500/45 bg-amber-500/10 p-4 text-sm" role="status" data-testid="service-end-notice">
          <p className="font-semibold">Service ends on 30 April for all staff.</p>
          <p className="text-muted-foreground">From 1 May, check-in and leave requests stop. April salary is still paid. You choose who rejoins from June, on the <Link href="/employees" className="underline">Employees page</Link>.</p>
        </div>
      )}

      {(hasAttendance || hasCalc) && <AttentionStrip items={items} />}

      <div className="grid gap-4 lg:grid-cols-12">
        {hasAttendance && (
          <div className={cn("lg:col-span-7", !hasCalc && "lg:col-span-12")}>
            {d ? <AttendanceCard dash={d} unmarked={unmarked.data?.unmarked ?? []} /> : <Skeleton className="h-72 w-full" />}
          </div>
        )}
        {hasCalc && (
          <div className={cn("lg:col-span-5", !hasAttendance && "lg:col-span-12")}>
            <PayrollCard month={month} year={year} draft={open} finalised={finalised} view={view.data} salariesSet={Boolean(salary.data?.some(r => r.monthlyGross !== null))} stats={stats} />
          </div>
        )}
        {!hasCalc && !hasAttendance && (
          <div className="lg:col-span-12 grid gap-4 md:grid-cols-3">
            {[{ t: "Total Employees", v: stats?.totalEmployees, i: Users }, { t: "Payroll Runs", v: stats?.payrollRuns, i: Banknote }, { t: "Payslips Generated", v: stats?.payslipsGenerated, i: FileText }].map(c => (
              <Card key={c.t}><CardHeader className="flex flex-row items-center justify-between pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">{c.t}</CardTitle><c.i className="h-4 w-4 text-muted-foreground" /></CardHeader>
                <CardContent>{isLoading ? <Skeleton className="h-8 w-24" /> : <span className="text-3xl font-bold">{c.v ?? 0}</span>}</CardContent></Card>
            ))}
          </div>
        )}
        {hasAttendance && d && <div className="lg:col-span-4"><LeaveToday dash={d} /></div>}
        {showComing && <div className="lg:col-span-4"><ComingUpCard rows={coming} /></div>}
        <div className={cn(showComing ? "lg:col-span-4" : "lg:col-span-12")}><QuickActions showPayroll={hasCalc} showAttendance={hasAttendance} /></div>
      </div>

      <Card data-testid="recent-activity">
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <div className="space-y-1">
            <CardTitle className="text-base">Recent activity</CardTitle>
            <p className="text-xs text-muted-foreground">The latest changes made in the system (the audit log).</p>
          </div>
          <Activity className="h-4 w-4 text-muted-foreground" />
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="space-y-3">{[1, 2, 3].map(i => <Skeleton key={i} className="h-10 w-full" />)}</div>
          ) : !stats?.recentActivity?.length ? (
            <p className="py-6 text-center text-sm text-muted-foreground" data-testid="empty-activity">No recent activity yet. Changes made in the system will appear here.</p>
          ) : (
            <div className="space-y-4">
              {stats.recentActivity.map(log => (
                <div key={log.id} className="flex items-start gap-3" data-testid={`activity-item-${log.id}`}>
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border bg-background"><ArrowRight className="h-3.5 w-3.5 text-muted-foreground" /></div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium leading-tight">{log.action}{log.entityType && <span className="font-normal text-muted-foreground"> on {log.entityType} {log.entityId ? `#${log.entityId}` : ""}</span>}</p>
                    <p className="text-xs text-muted-foreground">{log.details || "No additional details"}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground"><span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground">{log.performedByName || "System"}</span> <span className="font-mono">{formatDate(log.performedAt)}</span></p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

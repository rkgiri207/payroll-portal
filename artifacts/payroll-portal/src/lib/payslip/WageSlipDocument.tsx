/**
 * WageSlipDocument: the wage slip used for runs finalised from the payroll calculator (they carry `payslipCalc`).
 * Uploaded runs keep the older layout in PayslipDocument. Same fonts, same A4 page, same PDF pipeline.
 */
import React from 'react';
import { Document, Page, View, Text, Image, StyleSheet } from '@react-pdf/renderer';
import { amountInWords } from '../amountInWords';
import type { PayslipCalc, PayslipCompany, PayslipRecord, PayslipRun } from './PayslipDocument';

const INK = '#1c2540';
const BRAND = '#1f3a5f';
const MUTED = '#6b7280';
const LINE = '#e5e7eb';
const TILE = '#f3f4f8';

/** 12345.5 -> "12,345.50"; whole amounts have no decimals: 12345 -> "12,345" (Indian grouping). */
export function wageAmount(value: number | string | null | undefined): string {
  const n = typeof value === 'string' ? parseFloat(value) : (value ?? 0);
  if (!Number.isFinite(n)) return '0';
  const fixed = Math.abs(n).toFixed(2);
  const [whole, paise] = fixed.split('.') as [string, string];
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `${n < 0 ? '-' : ''}${grouped}${paise === '00' ? '' : `.${paise}`}`;
}

/** 'YYYY-MM-DD' -> 'DD-MM-YYYY'; anything else is shown as it is. */
export function dmy(value: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '');
  return m ? `${m[3]}-${m[2]}-${m[1]}` : (value ?? '');
}

export function wagePeriod(run: PayslipRun): string {
  const mm = String(run.payrollMonth).padStart(2, '0');
  const last = new Date(Date.UTC(run.payrollYear, run.payrollMonth, 0)).getUTCDate();
  return `01-${mm}-${run.payrollYear} to ${String(last).padStart(2, '0')}-${mm}-${run.payrollYear}`;
}

const num = (v: string | null | undefined): number => (v == null || v === '' ? 0 : parseFloat(v) || 0);

const s = StyleSheet.create({
  page: { fontFamily: 'NotoSans', fontSize: 9, color: INK, paddingTop: 36, paddingBottom: 56, paddingHorizontal: 40, backgroundColor: '#ffffff' },
  top: { flexDirection: 'row', justifyContent: 'space-between', borderBottomWidth: 1.5, borderBottomColor: BRAND, paddingBottom: 10 },
  brand: { flexDirection: 'row', flex: 1, paddingRight: 12 },
  logo: { width: 44, height: 44, marginRight: 10, objectFit: 'contain' },
  school: { fontSize: 16, fontWeight: 'bold', color: BRAND, marginBottom: 2 },
  sub: { fontSize: 8, color: MUTED, marginBottom: 1 },
  slipTitle: { fontSize: 14, fontWeight: 'bold', color: INK, textAlign: 'right' },
  slipRule: { fontSize: 7.5, color: MUTED, textAlign: 'right', marginTop: 2 },
  period: { fontSize: 9, color: MUTED, marginTop: 12, marginBottom: 10 },
  periodValue: { fontWeight: 'bold', color: INK },
  box: { borderWidth: 1, borderColor: LINE, borderRadius: 5, padding: 10, flexDirection: 'row', flexWrap: 'wrap' },
  field: { width: '50%', flexDirection: 'row', marginBottom: 4, paddingRight: 8 },
  fieldLabel: { width: 78, fontSize: 8.5, color: MUTED },
  fieldValue: { flex: 1, fontSize: 9, color: INK },
  tiles: { flexDirection: 'row', marginTop: 10, marginBottom: 12 },
  tile: { flex: 1, backgroundColor: TILE, borderRadius: 5, padding: 8, marginRight: 8 },
  tileLabel: { fontSize: 8, color: MUTED },
  tileValue: { fontSize: 14, fontWeight: 'bold', marginTop: 2 },
  cols: { flexDirection: 'row' },
  colLeft: { flex: 1.15, marginRight: 16 },
  colRight: { flex: 1 },
  heading: { fontSize: 9, fontWeight: 'bold', color: BRAND, marginBottom: 4, marginTop: 2 },
  th: { flexDirection: 'row', backgroundColor: TILE, paddingVertical: 4, paddingHorizontal: 6, borderBottomWidth: 0.5, borderBottomColor: '#cbd0dc' },
  tr: { flexDirection: 'row', paddingVertical: 4, paddingHorizontal: 6, borderBottomWidth: 0.5, borderBottomColor: LINE },
  trTotal: { flexDirection: 'row', paddingVertical: 4, paddingHorizontal: 6, borderBottomWidth: 1.5, borderBottomColor: BRAND },
  c1: { flex: 2 }, c2: { flex: 1, textAlign: 'right' }, c3: { flex: 1, textAlign: 'right' },
  bold: { fontWeight: 'bold' },
  extras: { marginTop: 10 },
  net: { backgroundColor: BRAND, borderRadius: 5, paddingVertical: 12, paddingHorizontal: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, marginBottom: 12 },
  netLabel: { color: '#ffffff', fontSize: 8.5, fontWeight: 'bold' },
  netWords: { color: '#dbe4f3', fontSize: 8, marginTop: 2 },
  netAmount: { color: '#ffffff', fontSize: 20, fontWeight: 'bold' },
  footer: { position: 'absolute', left: 40, right: 40, bottom: 28, borderTopWidth: 0.5, borderTopColor: LINE, paddingTop: 8 },
  footerText: { fontSize: 7.5, color: MUTED },
});

function Row({ label, a, b, bold }: { label: string; a?: string; b: string; bold?: boolean }) {
  return (
    <View style={bold ? s.trTotal : s.tr}>
      <Text style={[s.c1, bold ? s.bold : {}]}>{label}</Text>
      {a !== undefined ? <Text style={[s.c2, bold ? s.bold : {}]}>{a}</Text> : null}
      <Text style={[s.c3, bold ? s.bold : {}]}>{b}</Text>
    </View>
  );
}

interface Props { record: PayslipRecord; calc: PayslipCalc; run: PayslipRun; company: PayslipCompany }

export function WageSlipDocument({ record, calc, run, company }: Props) {
  const subLine = [company.phone, company.email, company.website].filter(Boolean).join('  |  ');
  const bank = [calc.bankAccount, calc.ifsc].filter(Boolean).join(' · ');
  const fields: Array<[string, string]> = [
    ['Employee name', record.employeeName],
    ['Employee ID', record.employeeCode],
    ...(record.designation ? [['Designation', record.designation] as [string, string]] : []),
    ...(record.joiningDate ? [['Date of joining', dmy(record.joiningDate)] as [string, string]] : []),
    ...(bank ? [['Bank account', bank] as [string, string]] : []),
    ...(calc.monthlyCtc ? [['Monthly CTC', wageAmount(calc.monthlyCtc)] as [string, string]] : []),
  ];
  // Anything beyond the four standard earnings (bonus, incentive, arrears) is paid on top of the net pay.
  const extras = Object.entries(record.additionalComponents ?? {})
    .filter(([key, value]) => key.toLowerCase() !== 'travel allowance' && num(value) !== 0)
    .map(([key, value]) => ({ label: key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').replace(/\b\w/g, c => c.toUpperCase()), amount: num(value) }));
  const otherDeductions = num(record.otherDeductions);
  // Named deductions are printed one per row; whatever has no name is "Others". Without names, the single row as before.
  const named = (calc.deductions ?? []).filter(d => d.amount > 0);
  const unnamed = Math.round((otherDeductions - named.reduce((t, d) => t + d.amount, 0)) * 100) / 100;
  const deductionRows: Array<{ label: string; amount: number }> = named.length === 0
    ? [{ label: 'Advances / fines / others', amount: otherDeductions }]
    : [...named, ...(unnamed > 0 ? [{ label: 'Others', amount: unnamed }] : [])];
  const totalDeductions = num(record.pfEmployee) + num(record.esiEmployee) + num(record.pt) + otherDeductions;
  const monthLabel = `${wagePeriod(run)}`;

  return (
    <Document title={`Wage Slip - ${record.employeeCode} - ${monthLabel}`} author={company.companyName} subject="Wage Slip">
      <Page size="A4" orientation="portrait" style={s.page}>
        <View style={s.top}>
          <View style={s.brand}>
            {company.logoDataUrl ? <Image src={company.logoDataUrl} style={s.logo} /> : null}
            <View style={{ flex: 1 }}>
              <Text style={s.school}>{company.companyName}</Text>
              {company.address ? <Text style={s.sub}>{company.address}</Text> : null}
              {subLine ? <Text style={s.sub}>{subLine}</Text> : null}
            </View>
          </View>
          <View>
            <Text style={s.slipTitle}>WAGE SLIP</Text>
            <Text style={s.slipRule}>Code on Wages (Andhra Pradesh) Rules, 2026</Text>
          </View>
        </View>

        <Text style={s.period}>Wage period: <Text style={s.periodValue}>{monthLabel}</Text></Text>

        <View style={s.box}>
          {fields.map(([label, value]) => (
            <View key={label} style={s.field}>
              <Text style={s.fieldLabel}>{label}</Text>
              <Text style={[s.fieldValue, label === 'Employee name' || label === 'Employee ID' ? s.bold : {}]}>{value}</Text>
            </View>
          ))}
        </View>

        <View style={s.tiles}>
          <View style={s.tile}><Text style={s.tileLabel}>Working days</Text><Text style={s.tileValue}>{wageAmount(calc.workingDays)}</Text></View>
          <View style={s.tile}><Text style={s.tileLabel}>Days payable</Text><Text style={s.tileValue}>{wageAmount(calc.daysPayable)}</Text></View>
          <View style={[s.tile, { marginRight: 0 }]}><Text style={s.tileLabel}>Loss of pay days</Text><Text style={s.tileValue}>{wageAmount(calc.lopDays)}</Text></View>
        </View>

        <View style={s.cols}>
          <View style={s.colLeft}>
            <Text style={s.heading}>EARNINGS (Rs)</Text>
            <View style={s.th}><Text style={[s.c1, s.bold]}>Component</Text><Text style={[s.c2, s.bold]}>Rate / month</Text><Text style={[s.c3, s.bold]}>Earned</Text></View>
            <Row label="Basic pay" a={wageAmount(calc.rate.basic)} b={wageAmount(calc.earned.basic)} />
            <Row label="Dearness allowance" a={wageAmount(calc.rate.da)} b={wageAmount(calc.earned.da)} />
            <Row label="House rent allowance" a={wageAmount(calc.rate.hra)} b={wageAmount(calc.earned.hra)} />
            <Row label="Travel allowance" a={wageAmount(calc.rate.other)} b={wageAmount(calc.earned.other)} />
            <Row label="Gross wages payable" a={wageAmount(calc.rate.gross)} b={wageAmount(calc.earned.gross)} bold />
          </View>
          <View style={s.colRight}>
            <Text style={s.heading}>DEDUCTIONS (Rs)</Text>
            <View style={s.th}><Text style={[s.c1, s.bold]}>Component</Text><Text style={[s.c3, s.bold]}>Amount</Text></View>
            <Row label={`Provident fund (${wageAmount(calc.pfPct)}%)`} b={wageAmount(record.pfEmployee)} />
            <Row label={`ESI (${wageAmount(calc.esiPct)}%)`} b={wageAmount(record.esiEmployee)} />
            <Row label="Professional tax (AP)" b={wageAmount(record.pt)} />
            {deductionRows.map(d => <Row key={d.label} label={d.label} b={wageAmount(d.amount)} />)}
            <Row label="Total deductions" b={wageAmount(totalDeductions)} bold />
          </View>
        </View>

        {extras.length > 0 ? (
          <View style={s.extras}>
            <Text style={s.heading}>ADDED AFTER NET PAY (Rs)</Text>
            {extras.map(x => <Row key={x.label} label={x.label} b={wageAmount(x.amount)} />)}
          </View>
        ) : null}

        <View style={s.net}>
          <View style={{ flex: 1, paddingRight: 12 }}>
            <Text style={s.netLabel}>NET WAGES PAID</Text>
            <Text style={s.netWords}>{amountInWords(record.netSalary)}</Text>
          </View>
          <Text style={s.netAmount}>Rs {wageAmount(record.netSalary)}</Text>
        </View>

        <View style={s.cols}>
          <View style={s.colLeft}>
            <Text style={s.heading}>STATUTORY WAGE BASE</Text>
            <Row label="Wages for PF & ESI (Basic + DA)" b={wageAmount(calc.earned.basic + calc.earned.da)} />
            <Row label="Allowances above 50% of gross" b={wageAmount(calc.allowancesAboveHalf)} />
          </View>
          <View style={s.colRight}>
            <Text style={s.heading}>EMPLOYER CONTRIBUTIONS</Text>
            <Row label={`Employer PF (${wageAmount(calc.pfPct)}%)`} b={wageAmount(calc.employerPf)} />
            <Row label={`Employer ESI (${wageAmount(calc.employerEsiPct)}%)`} b={wageAmount(calc.employerEsi)} />
            <Row label="Cost to company this month" b={wageAmount(calc.costToCompany)} bold />
          </View>
        </View>

        <View style={s.footer} fixed>
          <Text style={s.footerText}>This is a computer-generated wage slip and does not require a signature.</Text>
        </View>
      </Page>
    </Document>
  );
}

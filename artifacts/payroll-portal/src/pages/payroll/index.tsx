import { useState, ChangeEvent } from 'react';
import { PageHeader } from '@/components/page-header';
import { useLocation, Link } from 'wouter';
import { 
  useRequestPayrollUploadUrl, 
  useParsePayrollExcel, 
  useValidatePayroll,
  useImportPayroll,
  useGetColumnMapping,
  useSaveColumnMapping,
  useListPayrollRuns,
  getListPayrollRunsQueryKey
} from '@workspace/api-client-react';
import { formatINR, monthName, MONTHS } from '@/lib/format';
import { useQueryClient } from '@tanstack/react-query';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { CheckCircle2, ChevronRight, FileSpreadsheet, AlertTriangle } from 'lucide-react';
import { cn } from '@/lib/utils';

type Step = 1 | 2 | 3 | 4 | 5;

// Required fields — must be mapped before proceeding
const REQUIRED_FIELDS = [
  { key: 'employeeId', label: 'Employee ID' },
  { key: 'employeeName', label: 'Employee Name' },
];

// Recommended fields — not blocking but used for WhatsApp delivery and payslips
const RECOMMENDED_FIELDS = [
  { key: 'mobile', label: 'Mobile' },
  { key: 'designation', label: 'Designation' },
  { key: 'branch', label: 'Branch' },
  { key: 'joiningDate', label: 'Joining Date' },
];

// Payroll salary fields
const OPTIONAL_FIELDS = [
  { key: 'basic', label: 'Basic' },
  { key: 'da', label: 'DA' },
  { key: 'hra', label: 'HRA' },
  { key: 'travelAllowance', label: 'Travel Allowance' },
  { key: 'otherEarnings', label: 'Other Earnings' },
  { key: 'additionalEarnings', label: 'Additional Earnings Field' },
  { key: 'grossSalary', label: 'Gross Salary' },
  { key: 'pfEmployee', label: 'PF — Employee Contribution (12%)' },
  { key: 'pfEmployer', label: 'PF — Employer Contribution' },
  { key: 'esiEmployee', label: 'ESI — Employee Contribution (0.75%)' },
  { key: 'esiEmployer', label: 'ESI — Employer Contribution (3.25%)' },
  { key: 'pt', label: 'PT (Professional Tax)' },
  { key: 'lop', label: 'LOP' },
  { key: 'otherDeductions', label: 'Other Deductions' },
  { key: 'netSalary', label: 'Net Salary' },
];

export default function PayrollWizardPage() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [step, setStep] = useState<Step>(1);
  const [previewChip, setPreviewChip] = useState<'ALL' | 'VALID' | 'WARN' | 'ERR'>('ALL');
  const [payrollMonth, setPayrollMonth] = useState<number>(new Date().getMonth() + 1);
  const [payrollYear, setPayrollYear] = useState<number>(new Date().getFullYear());
  const [file, setFile] = useState<File | null>(null);
  
  // Step 1 -> 2 state
  const [objectPath, setObjectPath] = useState('');
  const [fileName, setFileName] = useState('');
  const [sheets, setSheets] = useState<string[]>([]);
  const [selectedSheet, setSelectedSheet] = useState('');
  const [excelHeaders, setExcelHeaders] = useState<string[]>([]);
  const [rowCount, setRowCount] = useState(0);
  const [isStep1Processing, setIsStep1Processing] = useState(false);
  
  // Step 2 mapping
  const { data: savedMapping } = useGetColumnMapping();
  const saveMappingMut = useSaveColumnMapping();
  const [columnMapping, setColumnMapping] = useState<Record<string, string>>({});
  
  // Step 3 state
  const [validationResult, setValidationResult] = useState<any>(null);
  
  // Step 5 state
  const [completedRunId, setCompletedRunId] = useState<number | null>(null);

  // Mutations
  const reqUrlMut = useRequestPayrollUploadUrl();
  const parseMut = useParsePayrollExcel();
  const validateMut = useValidatePayroll();
  const importMut = useImportPayroll();

  // Reset wizard
  const resetWizard = () => {
    setStep(1);
    setPreviewChip("ALL");
    setFile(null);
    setObjectPath('');
    setFileName('');
    setSheets([]);
    setSelectedSheet('');
    setExcelHeaders([]);
    setRowCount(0);
    setValidationResult(null);
    setCompletedRunId(null);
  };

  // --- Step 1 Handlers ---
  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const f = e.target.files[0];
      if (f.size > 20 * 1024 * 1024) {
        toast({ title: 'File too large', description: 'Maximum file size is 20MB.', variant: 'destructive' });
        e.target.value = '';
        setFile(null);
        return;
      }
      setFile(f);
    }
  };

  const handleStep1Next = async () => {
    if (!file || isStep1Processing) return;

    setIsStep1Processing(true);
    try {
      // 1. Get upload URL
      const { uploadURL, objectPath: path } = await reqUrlMut.mutateAsync({
        data: {
          name: file.name,
          size: file.size,
          contentType: file.type || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        }
      });
      
      // 2. Upload file directly via fetch (bypassing custom-fetch to avoid JSON parsing/headers)
      const uploadRes = await fetch(uploadURL, {
        method: 'PUT',
        headers: { 'Content-Type': file.type || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
        body: file
      });
      
      if (!uploadRes.ok) {
        throw new Error('Failed to upload file to storage');
      }
      
      // 3. Parse Excel
      const parseRes = await parseMut.mutateAsync({
        data: { objectPath: path }
      });
      
      setObjectPath(path);
      setFileName(file.name);
      setSheets(parseRes.sheets);
      setSelectedSheet(parseRes.selectedSheet || '');
      setExcelHeaders(parseRes.headers);
      setRowCount(parseRes.rowCount);
      
      // Pre-fill mapping
      const newMapping: Record<string, string> = { ...savedMapping?.mapping };
      
      // Auto-suggest for empty ones
      const allFields = [...REQUIRED_FIELDS, ...RECOMMENDED_FIELDS, ...OPTIONAL_FIELDS];
      allFields.forEach(f => {
        if (!newMapping[f.key]) {
          const match = parseRes.headers.find(h => h.toLowerCase().replace(/[^a-z0-9]/g, '') === f.label.toLowerCase().replace(/[^a-z0-9]/g, ''));
          if (match) newMapping[f.key] = match;
        }
      });
      
      setColumnMapping(newMapping);
      setStep(2);
    } catch (err: any) {
      toast({ title: 'Upload Failed', description: err.message || 'An error occurred during upload', variant: 'destructive' });
    } finally {
      setIsStep1Processing(false);
    }
  };

  // --- Step 2 Handlers ---
  const handleSheetChange = async (sheet: string) => {
    setSelectedSheet(sheet);
    try {
      const parseRes = await parseMut.mutateAsync({
        data: { objectPath, sheetName: sheet }
      });
      setExcelHeaders(parseRes.headers);
      setRowCount(parseRes.rowCount);
    } catch (err: any) {
      toast({ title: 'Parse Failed', description: err.message, variant: 'destructive' });
    }
  };

  const handleStep2Next = async () => {
    if (!columnMapping['employeeId'] || !columnMapping['employeeName']) {
      toast({ title: 'Validation Error', description: 'Employee ID and Employee Name must be mapped.', variant: 'destructive' });
      return;
    }
    
    // Save mapping for future
    saveMappingMut.mutate({ data: { mapping: columnMapping } });
    
    try {
      const res = await validateMut.mutateAsync({
        data: {
          objectPath,
          sheetName: selectedSheet,
          columnMapping,
          payrollMonth,
          payrollYear
        }
      });
      
      setValidationResult(res);
      setStep(3);
    } catch (err: any) {
      toast({ title: 'Validation Failed', description: err.message, variant: 'destructive' });
    }
  };

  // --- Step 3 Handlers ---
  const handleStep3Next = () => {
    setStep(4);
  };

  // --- Step 4 Handlers ---
  const handleImport = async (confirmedWithWarnings: boolean) => {
    try {
      const res = await importMut.mutateAsync({
        data: {
          objectPath,
          fileName,
          sheetName: selectedSheet,
          columnMapping,
          payrollMonth,
          payrollYear,
          confirmedWithWarnings
        }
      });
      setCompletedRunId(Number(res.payrollRunId));
      setStep(5);
      queryClient.invalidateQueries({ queryKey: getListPayrollRunsQueryKey() });
    } catch (err: any) {
      toast({ title: 'Import Failed', description: err.message, variant: 'destructive' });
    }
  };

  // Render Helpers
  const isWorking = reqUrlMut.isPending || parseMut.isPending || validateMut.isPending || importMut.isPending;
  const allFields = [...REQUIRED_FIELDS, ...RECOMMENDED_FIELDS, ...OPTIONAL_FIELDS];
  const previewRows: any[] = (validationResult?.rows ?? []).filter((r: any) =>
    previewChip === 'ALL' ? true
    : previewChip === 'ERR' ? r.errors.length > 0
    : previewChip === 'WARN' ? r.errors.length === 0 && r.warnings.length > 0
    : r.errors.length === 0 && r.warnings.length === 0);
  const unmappedExcelHeaders = excelHeaders.filter(h => !Object.values(columnMapping).includes(h));

  return (
    <div className="space-y-6 max-w-5xl mx-auto" data-testid="page-payroll-wizard">
      <PageHeader title="Upload Payroll" subtitle="Import payroll data from an Excel sheet, check it, then confirm." trail={[{ label: 'Payroll' }, { label: 'Upload Payroll' }]} />

      <ol className="mb-2 flex items-center rounded-xl border bg-card px-4 py-3" aria-label="Upload steps" data-testid="upload-steps">
        {['Upload', 'Map columns', 'Preview and check', 'Confirm', 'Done'].map((label, i) => {
          const s = i + 1;
          return (
            <li key={label} className={cn('flex items-center', s < 5 && 'flex-1')} aria-current={step === s ? 'step' : undefined}>
              <span className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                step >= s ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
              )}>
                {step > s ? <CheckCircle2 className="h-4 w-4" /> : s}
              </span>
              <span className={cn('ml-2 hidden whitespace-nowrap text-sm sm:inline', step === s ? 'font-semibold text-foreground' : 'text-muted-foreground')}>{label}</span>
              {s < 5 && <span className={cn('mx-3 h-px flex-1', step > s ? 'bg-primary' : 'bg-border')} />}
            </li>
          );
        })}
      </ol>

      {step === 1 && (
        <Card>
          <CardHeader>
            <CardTitle>Step 1: Upload Excel File</CardTitle>
            <CardDescription>Select the payroll period and upload your Excel file (.xlsx, .xls).</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Payroll Month</Label>
                <Select value={payrollMonth.toString()} onValueChange={(v) => setPayrollMonth(parseInt(v))}>
                  <SelectTrigger data-testid="select-month">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MONTHS.map((m, i) => (
                      <SelectItem key={i+1} value={(i+1).toString()}>{m}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Payroll Year</Label>
                <Input 
                  type="number" 
                  value={payrollYear} 
                  onChange={(e) => setPayrollYear(parseInt(e.target.value))} 
                  min={2000} 
                  max={2100}
                  data-testid="input-year"
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label>File Upload</Label>
              <div className="border-2 border-dashed rounded-md p-8 text-center bg-muted/20">
                <Input 
                  type="file" 
                  accept=".xlsx,.xls" 
                  onChange={handleFileChange} 
                  className="hidden" 
                  id="file-upload" 
                  data-testid="input-file"
                />
                <Label htmlFor="file-upload" className="cursor-pointer flex flex-col items-center">
                  <FileSpreadsheet className="h-10 w-10 text-muted-foreground mb-4" />
                  <span className="text-sm font-medium">Click to select file</span>
                  <span className="text-xs text-muted-foreground mt-1">Excel files up to 20MB</span>
                </Label>
              </div>
              {file && (
                <div className="flex items-center gap-2 mt-4 p-3 bg-secondary rounded-md text-sm">
                  <FileSpreadsheet className="h-4 w-4" />
                  <span className="font-medium truncate">{file.name}</span>
                  <span className="text-muted-foreground">({(file.size / 1024 / 1024).toFixed(2)} MB)</span>
                </div>
              )}
            </div>
          </CardContent>
          <CardFooter className="justify-end border-t p-4">
            <Button onClick={handleStep1Next} disabled={!file || isStep1Processing} data-testid="btn-next-1">
              {isStep1Processing ? 'Uploading...' : 'Next Step'}
              {!isStep1Processing && <ChevronRight className="ml-2 h-4 w-4" />}
            </Button>
          </CardFooter>
        </Card>
      )}

      {step === 2 && (
        <Card>
          <CardHeader>
            <CardTitle>Step 2: Select Worksheet & Map Columns</CardTitle>
            <CardDescription>Tell us which Excel columns correspond to our required payroll fields.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="flex items-center justify-between p-4 bg-muted/30 rounded-md">
              <div className="space-y-1">
                <Label>Selected Worksheet</Label>
                {sheets.length > 1 ? (
                  <Select value={selectedSheet} onValueChange={handleSheetChange}>
                    <SelectTrigger className="w-[250px]" data-testid="select-sheet">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {sheets.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                    </SelectContent>
                  </Select>
                ) : (
                  <p className="font-medium">{selectedSheet}</p>
                )}
              </div>
              <div className="text-right">
                <p className="text-sm text-muted-foreground">Found Data Rows</p>
                <p className="font-medium text-lg">{rowCount}</p>
              </div>
            </div>

            <div className="space-y-4">
              <h3 className="font-medium">Column Mapping</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {allFields.map((field) => {
                  const isReq = REQUIRED_FIELDS.some(r => r.key === field.key);
                  const isRec = RECOMMENDED_FIELDS.some(r => r.key === field.key);
                  return (
                    <div key={field.key} className="flex flex-col gap-2">
                      <Label className="flex items-center gap-2">
                        {field.label}
                        {isReq && <span className="text-red-500">*</span>}
                        {isReq && <Badge variant="outline" className="text-[10px] h-4 px-1">Required</Badge>}
                        {isRec && <Badge variant="outline" className="text-[10px] h-4 px-1 text-blue-600 border-blue-300">Recommended</Badge>}
                      </Label>
                      <Select 
                        value={columnMapping[field.key] || 'none'} 
                        onValueChange={(v) => setColumnMapping({...columnMapping, [field.key]: v === 'none' ? '' : v})}
                      >
                        <SelectTrigger data-testid={`select-map-${field.key}`}>
                          <SelectValue placeholder="(Not mapped)" />
                        </SelectTrigger>
                        <SelectContent className="max-h-72">
                          <SelectItem value="none" className="text-muted-foreground italic">(Not mapped)</SelectItem>
                          {excelHeaders.map(h => (
                            <SelectItem key={h} value={h}>{h}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )
                })}
              </div>
            </div>

            {unmappedExcelHeaders.length > 0 && (
              <div className="space-y-2 pt-4 border-t">
                <Label>Unmapped Excel Columns (will be ignored)</Label>
                <div className="flex flex-wrap gap-2">
                  {unmappedExcelHeaders.map(h => (
                    <Badge key={h} variant="secondary" className="font-normal text-muted-foreground">{h}</Badge>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
          <CardFooter className="justify-between border-t p-4">
            <Button variant="outline" onClick={() => setStep(1)} disabled={isWorking}>Back</Button>
            <Button onClick={handleStep2Next} disabled={isWorking} data-testid="btn-next-2">
              {isWorking ? 'Validating...' : 'Preview & Validate'}
              {!isWorking && <ChevronRight className="ml-2 h-4 w-4" />}
            </Button>
          </CardFooter>
        </Card>
      )}

      {step === 3 && validationResult && (
        <Card>
          <CardHeader>
            <CardTitle>Step 3: Preview & Validate</CardTitle>
            <CardDescription>Review the data before importing. Fix errors in Excel and re-upload if necessary.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {validationResult.existingRunWarning && (
              <div className="p-4 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-md flex items-start gap-3 text-yellow-800 dark:text-yellow-200">
                <AlertTriangle className="h-5 w-5 shrink-0" />
                <div>
                  <p className="font-medium">Warning: Existing Payroll Run</p>
                  <p className="text-sm">{validationResult.existingRunWarning}</p>
                </div>
              </div>
            )}

            {validationResult.duplicateIds?.length > 0 && (
              <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md flex items-start gap-3 text-red-800 dark:text-red-200">
                <AlertTriangle className="h-5 w-5 shrink-0" />
                <div>
                  <p className="font-medium">Error: Duplicate Employee IDs</p>
                  <div className="flex flex-wrap gap-2 mt-2">
                    {validationResult.duplicateIds.map((id: string) => (
                      <Badge key={id} variant="destructive">{id}</Badge>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {validationResult.unmappedColumns?.length > 0 && (
              <div className="p-4 bg-muted/50 border rounded-md">
                <p className="font-medium text-sm text-muted-foreground mb-2">Unmapped columns (ignored)</p>
                <div className="flex flex-wrap gap-2">
                  {validationResult.unmappedColumns.map((c: string) => (
                    <Badge key={c} variant="secondary" className="font-normal">{c}</Badge>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="p-4 bg-muted/30 rounded-md border text-center">
                <p className="text-sm text-muted-foreground">Total Rows</p>
                <p className="text-2xl font-bold">{validationResult.summary.total}</p>
              </div>
              <div className="p-4 bg-green-50 dark:bg-green-900/10 border-green-200 dark:border-green-900 rounded-md border text-center">
                <p className="text-sm text-green-700 dark:text-green-400">Valid</p>
                <p className="text-2xl font-bold text-green-700 dark:text-green-400">{validationResult.summary.valid}</p>
              </div>
              <div className="p-4 bg-yellow-50 dark:bg-yellow-900/10 border-yellow-200 dark:border-yellow-900 rounded-md border text-center">
                <p className="text-sm text-yellow-700 dark:text-yellow-400">Warnings</p>
                <p className="text-2xl font-bold text-yellow-700 dark:text-yellow-400">{validationResult.summary.withWarnings}</p>
              </div>
              <div className="p-4 bg-red-50 dark:bg-red-900/10 border-red-200 dark:border-red-900 rounded-md border text-center">
                <p className="text-sm text-red-700 dark:text-red-400">Errors</p>
                <p className="text-2xl font-bold text-red-700 dark:text-red-400">{validationResult.summary.withErrors}</p>
              </div>
            </div>

            {/* WhatsApp Readiness Summary */}
            <div className="p-4 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-md">
              <p className="font-medium text-blue-800 dark:text-blue-200 text-sm mb-3">📱 WhatsApp Readiness</p>
              <div className="grid grid-cols-3 gap-4">
                <div className="text-center">
                  <p className="text-2xl font-bold text-green-600">{validationResult.summary.validMobileCount ?? 0}</p>
                  <p className="text-xs text-muted-foreground mt-1">Valid mobile numbers</p>
                </div>
                <div className="text-center">
                  <p className="text-2xl font-bold text-yellow-600">{validationResult.summary.missingMobileCount ?? 0}</p>
                  <p className="text-xs text-muted-foreground mt-1">Missing mobile numbers</p>
                </div>
                <div className="text-center">
                  <p className="text-2xl font-bold text-red-600">{validationResult.summary.invalidMobileCount ?? 0}</p>
                  <p className="text-xs text-muted-foreground mt-1">Invalid mobile numbers</p>
                </div>
              </div>
              {(validationResult.summary.missingMobileCount > 0 || validationResult.summary.invalidMobileCount > 0) && (
                <p className="text-xs text-blue-700 dark:text-blue-300 mt-3">
                  Payroll import will proceed. Affected employees will not receive WhatsApp payslips until mobile numbers are corrected.
                </p>
              )}
            </div>

            <div className="flex gap-8 justify-center py-4 border-y">
              <div className="text-center">
                <p className="text-sm text-muted-foreground">Total Gross</p>
                <p className="font-mono font-medium">{formatINR(validationResult.summary.totalGross)}</p>
              </div>
              <div className="text-center">
                <p className="text-sm text-muted-foreground">Total Deductions</p>
                <p className="font-mono font-medium">{formatINR(validationResult.summary.totalDeductions)}</p>
              </div>
              <div className="text-center">
                <p className="text-sm text-muted-foreground">Net Salary</p>
                <p className="font-mono font-bold text-primary">{formatINR(validationResult.summary.totalNet)}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter rows">
              {([['ALL', 'All', validationResult.summary.total], ['VALID', 'Valid', validationResult.summary.valid], ['WARN', 'Warnings', validationResult.summary.withWarnings], ['ERR', 'Errors', validationResult.summary.withErrors]] as const).map(([key, label, n]) => (
                <Button key={key} type="button" size="sm" variant={previewChip === key ? 'default' : 'outline'} className="h-8 rounded-full" aria-pressed={previewChip === key} onClick={() => setPreviewChip(key)}>
                  {label} <span className="ml-1.5 tabular-nums opacity-80">{n}</span>
                </Button>
              ))}
            </div>

            <div className="border rounded-xl overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-16">Row</TableHead>
                    <TableHead>Employee ID</TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead>Mobile</TableHead>
                    <TableHead className="text-right">Gross</TableHead>
                    <TableHead className="text-right">Deductions</TableHead>
                    <TableHead className="text-right">Net</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {previewRows.slice(0, 100).map((row: any, i: number) => (
                    <TableRow key={i} className={row.errors.length > 0 ? "bg-red-50/50 dark:bg-red-950/20" : row.warnings.length > 0 ? "bg-yellow-50/50 dark:bg-yellow-950/20" : ""}>
                      <TableCell>{row.rowIndex}</TableCell>
                      <TableCell className="font-medium">{row.employeeCode || '—'}</TableCell>
                      <TableCell>{row.employeeName || '—'}</TableCell>
                      <TableCell className="text-sm">
                        {row.mobileStatus === 'valid' ? (
                          <span className="text-green-700 dark:text-green-400 font-mono">{row.mobileNumber} ✓</span>
                        ) : row.mobileStatus === 'missing' ? (
                          <span className="text-yellow-600 dark:text-yellow-400">— ⚠</span>
                        ) : (
                          <span className="text-red-600 dark:text-red-400" title={row.warnings?.find((w: string) => w.startsWith('Invalid mobile')) || 'Invalid mobile'}>
                            {row.mobileNumber || '—'} ✕
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">{formatINR(row.grossSalary)}</TableCell>
                      <TableCell className="text-right">{formatINR(row.totalDeductions)}</TableCell>
                      <TableCell className="text-right font-bold">{formatINR(row.netSalary)}</TableCell>
                      <TableCell>
                        {row.errors.length > 0 ? (
                          <div className="flex flex-col gap-1">
                            <Badge variant="destructive" className="w-fit">Error</Badge>
                            <span className="text-xs text-red-600 truncate max-w-[200px]" title={row.errors.join(', ')}>{row.errors[0]}</span>
                          </div>
                        ) : row.warnings.length > 0 ? (
                          <div className="flex min-w-[220px] max-w-[280px] flex-col gap-1.5">
                            <Badge variant="warning" className="w-fit">Warning</Badge>
                            {row.warnings
                              .filter((message: string) => !(row.calculationWarnings ?? []).some(
                                (warning: any) => message === `Cell ${warning.cell}: calculated value does not match the formula result.`,
                              ))
                              .map((message: string, warningIndex: number) => (
                                <span key={`warning-${warningIndex}`} className="text-xs text-yellow-700 dark:text-yellow-400">
                                  {message}
                                </span>
                              ))}
                            {(row.calculationWarnings ?? []).map((warning: any) => (
                              <div key={`calculation-${warning.cell}`} className="text-xs text-red-700 dark:text-red-400">
                                <p className="font-medium">Employee: {row.employeeCode || `row ${row.rowIndex}`}</p>
                                <p className="mt-0.5">⚠ Calculation mismatch — Cell {warning.cell}</p>
                                <p>Excel value: {formatINR(warning.excelValue)}</p>
                                <p>
                                  Expected result:{' '}
                                  <span className="text-[15px] font-semibold">{formatINR(warning.expectedValue)}</span>
                                </p>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <Badge variant="success">Valid</Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                  {previewRows.length > 100 && (
                    <TableRow>
                      <TableCell colSpan={8} className="text-center text-muted-foreground py-4">
                        ...and {previewRows.length - 100} more rows
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </CardContent>
          <CardFooter className="justify-between border-t p-4">
            <Button variant="outline" onClick={() => setStep(2)}>Back</Button>
            {validationResult.summary.withErrors > 0 ? (
              <Button disabled variant="secondary" data-testid="btn-import-disabled">
                Fix errors to continue
              </Button>
            ) : validationResult.summary.withWarnings > 0 ? (
              <Button onClick={handleStep3Next} className="bg-yellow-600 hover:bg-yellow-700 text-white" data-testid="btn-next-3-warning">
                Continue with Warnings
                <ChevronRight className="ml-2 h-4 w-4" />
              </Button>
            ) : (
              <Button onClick={handleStep3Next} data-testid="btn-next-3">
                Continue to Import
                <ChevronRight className="ml-2 h-4 w-4" />
              </Button>
            )}
          </CardFooter>
        </Card>
      )}

      {step === 4 && validationResult && (
        <Card>
          <CardHeader>
            <CardTitle>Step 4: Confirm Import</CardTitle>
            <CardDescription>Final check before creating the payroll run.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="bg-muted p-6 rounded-lg grid grid-cols-2 gap-8">
              <div className="space-y-4">
                <div>
                  <p className="text-sm text-muted-foreground">Payroll Period</p>
                  <p className="font-semibold text-xl">{monthName(payrollMonth)} {payrollYear}</p>
                </div>
                <div>
                  <p className="text-sm text-muted-foreground">Valid Employees</p>
                  <p className="font-semibold text-xl">{validationResult.summary.valid + validationResult.summary.withWarnings}</p>
                </div>
                {validationResult.summary.withWarnings > 0 && (
                  <div>
                    <p className="text-sm text-yellow-600">Importing with {validationResult.summary.withWarnings} warnings</p>
                  </div>
                )}
              </div>
              <div className="space-y-4">
                <div>
                  <p className="text-sm text-muted-foreground">Total Gross</p>
                  <p className="font-mono font-medium text-lg">{formatINR(validationResult.summary.totalGross)}</p>
                </div>
                <div>
                  <p className="text-sm text-muted-foreground">Total Deductions</p>
                  <p className="font-mono font-medium text-lg text-muted-foreground">{formatINR(validationResult.summary.totalDeductions)}</p>
                </div>
                <div>
                  <p className="text-sm text-muted-foreground">Total Net Salary</p>
                  <p className="font-mono font-bold text-xl text-primary">{formatINR(validationResult.summary.totalNet)}</p>
                </div>
              </div>
            </div>
          </CardContent>
          <CardFooter className="justify-between border-t p-4">
            <Button variant="outline" onClick={() => setStep(3)} disabled={isWorking}>Cancel</Button>
            <Button 
              onClick={() => handleImport(validationResult.summary.withWarnings > 0)} 
              disabled={isWorking}
              data-testid="btn-confirm-import"
            >
              {isWorking ? 'Importing...' : 'Confirm Import'}
            </Button>
          </CardFooter>
        </Card>
      )}

      {step === 5 && (
        <Card className="text-center py-12">
          <CardContent className="space-y-6 flex flex-col items-center">
            <div className="w-16 h-16 bg-green-100 text-green-600 rounded-full flex items-center justify-center">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <div className="space-y-2">
              <h2 className="text-2xl font-bold">Import Successful</h2>
              <p className="text-muted-foreground">Your payroll data has been imported successfully.</p>
            </div>
            <div className="flex gap-4 pt-4">
              <Button variant="outline" onClick={resetWizard} data-testid="btn-upload-another">
                Upload Another
              </Button>
              <Button asChild data-testid="btn-view-run">
                <Link href={`/payroll/runs/${completedRunId}`}>View Payroll Run</Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

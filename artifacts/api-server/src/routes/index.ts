import { Router } from 'express';
import healthRouter from './health';
import authRouter from './auth';
import companySettingsRouter from './companySettings';
import dashboardRouter from './dashboard';
import auditLogsRouter from './auditLogs';
import storageRouter from './storage';
import employeesRouter from './employees';
import payrollRouter from './payroll';
import payrollRunsRouter from './payrollRuns';
import payslipsRouter from './payslips';
import payslipSharesRouter from './payslipShares';
import payrollWhatsAppRouter from './payrollWhatsApp';
import attendanceRouter from './attendance';
import leaveFormRouter from './leaveForm';
import permissionFormRouter from './permissionForm';
import payrollCalcRouter from './payrollCalc';
import usersRouter from './users';
import backupsRouter from './backups';

const router = Router();

router.use(healthRouter);
router.use(authRouter);
// Before the routers that guard everything below their mount point.
router.use(usersRouter);
router.use(backupsRouter);
router.use(companySettingsRouter);
router.use(dashboardRouter);
router.use(auditLogsRouter);
router.use(storageRouter);
router.use(employeesRouter);
router.use(payrollRouter);
router.use(payrollRunsRouter);
router.use(payslipsRouter);
router.use(payslipSharesRouter);
router.use(payrollWhatsAppRouter);
router.use(attendanceRouter);
router.use(leaveFormRouter);
router.use(permissionFormRouter);
router.use(payrollCalcRouter);

export default router;

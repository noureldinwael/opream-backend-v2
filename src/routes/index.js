'use strict';

const express = require('express');
const { protect, authorize } = require('../middlewares/auth');
const { rateLimit } = require('../middlewares/rateLimit');
const config = require('../config');

const auth = require('../controllers/authController');
const students = require('../controllers/studentController');
const seasons = require('../controllers/seasonController');
const companies = require('../controllers/companyController');
const bm = require('../controllers/branchMentorController');
const opps = require('../controllers/opportunityController');
const apps = require('../controllers/applicationController');
const interviews = require('../controllers/interviewController');
const exams = require('../controllers/examController');
const placements = require('../controllers/placementController');
const sessions = require('../controllers/sessionController');
const attendance = require('../controllers/attendanceController');
const materials = require('../controllers/materialController');
const training = require('../controllers/trainingController');
const finals = require('../controllers/finalController');
const platform = require('../controllers/platformController');
const announcements = require('../controllers/announcementController');
const devices = require('../controllers/deviceController');
const exp = require('../controllers/exportController');
const realtime = require('../controllers/realtimeController');

const router = express.Router();

const ADMIN = authorize('admin');
const COMPANY = authorize('company_admin');
const COMPANY_OR_MENTOR = authorize('company_admin', 'mentor');
const STUDENT = authorize('student');
const STAFF = authorize('admin', 'company_admin', 'mentor');
const ANY = authorize('admin', 'company_admin', 'mentor', 'student');

// Brute-force protection on credential endpoints (per process; see README for multi-instance deployments)
const authLimit = rateLimit({
  windowMs: 15 * 60_000,
  max: config.rateLimit.authMax,
  key: 'auth',
  failClosed: true,
});
// Public certificate check: no login, so it gets its own per-IP limit (M19-BR8).
const verifyLimit = rateLimit({ windowMs: 60_000, max: 30, name: 'verify' });

// ---- Auth (public, rate-limited) ----
router.post('/auth/login', authLimit, auth.login);
router.post('/auth/refresh', authLimit, auth.refresh);
router.post('/auth/logout', auth.logout);
router.post('/auth/forgot-password', authLimit, auth.forgotPassword);
router.post('/auth/reset-password', authLimit, auth.resetPassword);
router.post('/auth/activate', authLimit, auth.activate);
router.get('/auth/me', protect, auth.me);

// Public: certificate verification (returns validity only)
router.get('/certificates/verify/:number', verifyLimit, finals.verifyCertificate);

// Everything below requires a valid, live session
router.use(protect);

// ---- Seasons (admin) ----
router.get('/seasons', ANY, seasons.listSeasons);
router.post('/seasons', ADMIN, seasons.createSeason);
router.get('/seasons/:id', ANY, seasons.getSeason);
router.patch('/seasons/:id', ADMIN, seasons.updateSeason);
router.post('/seasons/:id/publish', ADMIN, seasons.publishSeason);
router.post('/seasons/:id/close', ADMIN, seasons.closeSeason);
router.post('/seasons/:id/archive', ADMIN, seasons.archiveSeason);

// ---- Students (admin; company roles see only their placed students through placements) ----
router.get('/students', ADMIN, students.listStudents);
router.post('/students', ADMIN, students.createStudent);
router.post('/students/import', ADMIN, students.importStudents);
router.get('/students/:id', ADMIN, students.getStudent);
router.patch('/students/:id', ADMIN, students.updateStudent);
router.post('/students/:id/eligibility', ADMIN, students.setEligibility);
router.post('/students/:id/archive', ADMIN, students.archiveStudent);

// ---- Companies ----
router.get('/companies', authorize('admin', 'company_admin'), companies.listCompanies);
router.post('/companies', ADMIN, companies.createCompany);
router.get('/companies/:id', authorize('admin', 'company_admin'), companies.getCompany);
router.patch('/companies/:id', authorize('admin', 'company_admin'), companies.updateCompany);
router.post('/companies/:id/submit', COMPANY, companies.submitForReview);
router.post('/companies/:id/approve', ADMIN, companies.approveCompany);
router.post('/companies/:id/reject', ADMIN, companies.rejectCompany);
router.post('/companies/:id/contract', ADMIN, companies.contractAction);

// ---- Branches and mentors (company admin) ----
router.get('/branches', authorize('admin', 'company_admin'), bm.listBranches);
router.post('/branches', COMPANY, bm.createBranch);
router.patch('/branches/:id', COMPANY, bm.updateBranch);
router.get('/mentors', authorize('admin', 'company_admin'), bm.listMentors);
router.post('/mentors', COMPANY, bm.inviteMentor);
router.patch('/mentors/:id', COMPANY, bm.updateMentor);
router.post('/mentors/:id/deactivate', COMPANY, bm.deactivateMentor);

// ---- Opportunities ----
router.get('/opportunities', ANY, opps.listOpportunities);
router.post('/opportunities', COMPANY, opps.createOpportunity);
router.get('/opportunities/:id', ANY, opps.getOpportunity);
router.patch('/opportunities/:id', COMPANY, opps.updateOpportunity);
router.post('/opportunities/:id/submit', COMPANY, opps.submitOpportunity);
router.post('/opportunities/:id/approve', ADMIN, opps.approveOpportunity);
router.post('/opportunities/:id/return', ADMIN, opps.returnOpportunity);
router.post('/opportunities/:id/reject', ADMIN, opps.rejectOpportunity);
router.post('/opportunities/:id/pause', COMPANY, opps.pauseOpportunity);
router.post('/opportunities/:id/resume', COMPANY, opps.resumeOpportunity);
router.post('/opportunities/:id/close', COMPANY, opps.closeOpportunity);
router.get('/opportunities/:id/seats', authorize('admin', 'company_admin'), apps.seatBoard);
router.get('/opportunities/:id/applicants', COMPANY, apps.applicantBoard);
router.post('/opportunities/:id/apply', STUDENT, apps.applyToOpportunity);
router.get('/opportunities/:id/materials', ANY, materials.listMaterials);
router.post('/materials', COMPANY, materials.createMaterial);
router.get('/materials/:id/download-link', ANY, materials.downloadLink);
router.get('/materials/:id/file', ANY, materials.streamFile);
router.post('/materials/:id/scan-result', ADMIN, materials.recordScanResult);
router.delete('/materials/:id', COMPANY, materials.archiveMaterial);

// ---- Applications, offers, admissions ----
router.get('/applications/mine', STUDENT, apps.myApplications);
router.post('/applications/:id/withdraw', STUDENT, apps.withdrawApplication);
router.post('/applications/:id/decision', COMPANY, apps.decideApplication);
router.post('/applications/bulk-decision', COMPANY, apps.bulkDecision);
router.post('/applications/:id/note', COMPANY, apps.addNote);
router.post('/applications/:id/rating', COMPANY, apps.rateApplication);
router.get('/offers/mine', STUDENT, apps.myOffers);
router.post('/offers/:id/accept', STUDENT, apps.acceptOffer);
router.post('/offers/:id/decline', STUDENT, apps.declineOffer);
router.get('/admissions/monitor', ADMIN, apps.admissionsMonitor);

// ---- Interviews ----
router.get('/interviews', authorize('admin', 'company_admin', 'mentor', 'student'), interviews.listInterviews);
router.post('/interviews', COMPANY, interviews.scheduleInterview);
router.post('/interviews/:id/confirm', STUDENT, interviews.confirmInterview);
router.post('/interviews/:id/reschedule-request', STUDENT, interviews.requestReschedule);
router.post('/interviews/:id/reschedule', COMPANY, interviews.applyReschedule);
router.post('/interviews/:id/complete', COMPANY_OR_MENTOR, interviews.completeInterview);
router.get('/interviews/:id/calendar.ics', authorize('company_admin', 'mentor', 'student'), interviews.interviewIcs);

// ---- Exams ----
router.post('/exams', COMPANY, exams.createExam);
router.post('/question-bank', COMPANY, exams.createBankQuestion);
router.get('/question-bank', authorize('admin', 'company_admin'), exams.listBankQuestions);
router.patch('/exams/:id', COMPANY, exams.updateExam);
router.post('/exams/:id/publish', COMPANY, exams.publishExam);
router.get('/exams/:id', STUDENT, exams.getExamForStudent);
router.put('/exams/:id/answers', STUDENT, exams.autosaveAnswers);
router.post('/exams/:id/submit', STUDENT, exams.submitExam);
router.get('/exams/:id/result', STUDENT, exams.myExamResult);
router.get('/exams/:id/submissions', COMPANY, exams.examSubmissions);
router.patch('/exams/submissions/:id/grade', COMPANY, exams.gradeShortAnswers);

// ---- Placements ----
router.get('/placements', ANY, placements.listPlacements);
router.post('/placements', COMPANY, placements.createPlacement);
router.get('/placements/:id', ANY, placements.getPlacement);
router.post('/placements/:id/approve', ADMIN, placements.approvePlacement);
router.post('/placements/:id/reject', ADMIN, placements.rejectPlacement);
router.post('/placements/:id/terminate', ADMIN, placements.terminatePlacement);
router.post('/placements/:id/cancel', ADMIN, placements.cancelPlacement);
router.post('/placements/:id/transfer', ADMIN, placements.transferPlacement);
router.get('/placements/:id/attendance', STAFF, placements.placementAttendance);
router.get('/placements/:id/tasks', ANY, training.listTasks);
router.post('/placements/:id/tasks', authorize('mentor'), training.createTask);
router.get('/placements/:id/reports', ANY, training.listReports);
router.post('/placements/:id/evaluation/compute', COMPANY_OR_MENTOR, training.computeEvaluation);
router.post('/placements/:id/violations', authorize('mentor', 'company_admin'), training.reportViolation);
router.post('/placements/:id/certificate', ADMIN, finals.issueCertificate);

// ---- Sessions and attendance ----
router.get('/sessions', ANY, sessions.listSessions);
router.post('/sessions', authorize('mentor', 'company_admin'), sessions.createSession);
router.post('/sessions/recurring', authorize('mentor', 'company_admin'), sessions.createRecurringSession);
router.patch('/sessions/:id', authorize('mentor', 'company_admin'), sessions.updateSession);
router.post('/sessions/:id/cancel', authorize('mentor', 'company_admin'), sessions.cancelSession);
router.get('/sessions/:id/qr', COMPANY_OR_MENTOR, attendance.sessionQr);
router.get('/sessions/:id/attendance', COMPANY_OR_MENTOR, attendance.sessionRoster);
router.post('/attendance/check-in', STUDENT, attendance.checkIn);
router.post('/attendance/check-out', STUDENT, attendance.checkOut);
router.post('/attendance/manual', COMPANY_OR_MENTOR, attendance.manualMark);
router.post('/attendance/excuses', STUDENT, attendance.submitExcuse);
router.post('/attendance/:id/excuse/decision', COMPANY_OR_MENTOR, attendance.decideExcuse);
router.post('/attendance/corrections', COMPANY_OR_MENTOR, attendance.requestCorrection);
router.post('/attendance/:id/correction/decision', ADMIN, attendance.decideCorrection);

// ---- Training (tasks, submissions, daily reports, results) ----
router.post('/tasks/:id/submissions', STUDENT, training.submitTask);
router.get('/tasks/:id/submissions', COMPANY_OR_MENTOR, training.listSubmissions);
router.post('/submissions/:id/grade', authorize('mentor', 'company_admin'), training.gradeSubmission);
router.post('/reports', STUDENT, training.submitReport);
router.post('/reports/:id/review', authorize('mentor', 'company_admin'), training.reviewReport);
router.post('/evaluations/:id/adjust', ADMIN, training.adjustEvaluation);
router.post('/evaluations/:id/approve', ADMIN, training.approveEvaluation);

// ---- Final projects, teams, certificates ----
router.post('/final-projects', COMPANY, finals.createProject);
router.post('/final-projects/:id/teams', STUDENT, finals.createTeam);
router.post('/teams/:id/lock', STUDENT, finals.lockTeam);
router.post('/teams/:id/submission', STUDENT, finals.submitProject);
router.post('/teams/:id/grade', authorize('company_admin', 'mentor'), finals.gradeTeam);
router.patch('/teams/:id/members', authorize('company_admin', 'student'), finals.changeMembers);
router.post('/teams/:id/members/:studentId/adjustment', authorize('company_admin', 'mentor'), finals.adjustMember);
router.post('/final-projects/:id/milestones/:index/complete', authorize('company_admin', 'mentor'), finals.completeMilestone);
router.get('/certificates/:id/pdf', authorize('admin', 'student'), finals.certificatePdfDownload);
router.post('/certificates/:id/revoke', ADMIN, finals.revokeCertificate);

// ---- Platform: chat, notifications, KPIs, exports, audit ----
router.post('/threads', ANY, platform.createThread);
router.get('/threads', ANY, platform.listThreads);
router.post('/threads/:id/messages', ANY, platform.sendMessage);
router.get('/threads/:id/messages', ANY, platform.listMessages);
router.post('/messages/:id/retract', ANY, platform.retractMessage);
router.get('/notifications', ANY, platform.listNotifications);
router.post('/notifications/read', ANY, platform.markNotificationsRead);
router.put('/notifications/preferences', ANY, platform.updatePreferences);
router.get('/kpis', authorize('admin', 'company_admin'), platform.getKpis);
router.post('/threads/:id/convert-to-ticket', ANY, platform.convertToTicket);
router.post('/threads/:id/ticket-status', ANY, platform.setTicketStatus);
router.get('/realtime/stream', ANY, realtime.streamEvents);

// Announcements (College all; company admin own students and mentors only)
router.post('/announcements', authorize('admin', 'company_admin'), announcements.createAnnouncement);
router.get('/announcements', authorize('admin', 'company_admin'), announcements.listAnnouncements);

// Push devices
router.post('/devices', ANY, devices.registerDevice);
router.delete('/devices/:token', ANY, devices.removeDevice);

// Async exports (queued, processed by the export job, download by requester only)
router.post('/exports', authorize('admin', 'company_admin'), exp.createExport);
router.get('/exports/:id', authorize('admin', 'company_admin'), exp.getExport);
router.get('/exports/:id/download', authorize('admin', 'company_admin'), exp.downloadExport);

router.get('/audit', ADMIN, platform.listAudit);

module.exports = router;

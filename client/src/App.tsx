import { Routes, Route, Navigate } from 'react-router'
import Landing from '@/pages/Landing'
import RequireRole from '@/auth/RequireRole'
import AdminHome from '@/pages/admin/AdminHome'
import AdminCohorts from '@/pages/admin/AdminCohorts'
import AdminCohortDetail from '@/pages/admin/AdminCohortDetail'
import AdminUsers from '@/pages/admin/AdminUsers'
import FacultyHome from '@/pages/faculty/FacultyHome'
import FacultyAssignments from '@/pages/faculty/FacultyAssignments'
import AssignmentEditorPage from '@/pages/faculty/create/AssignmentEditorPage'
import ReviewWorkspace from '@/pages/faculty/review/ReviewWorkspace'
import StudentHome from '@/pages/student/StudentHome'
import StudentAssignmentPage from '@/pages/student/StudentAssignmentPage'
import SubmissionReceiptPage from '@/pages/student/SubmissionReceiptPage'
import StudentResultsPage from '@/pages/student/StudentResultsPage'
import ConcernsPage from '@/pages/faculty/ConcernsPage'
import HeadHome from '@/pages/head/HeadHome'
import { HeadAtRisk, HeadList } from '@/pages/head/HeadLists'
import CohortProgressPage from '@/pages/CohortProgressPage'

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/admin" element={<RequireRole role="admin" />}>
        <Route index element={<AdminHome />} />
        <Route path="cohorts" element={<AdminCohorts />} />
        <Route path="cohorts/:id" element={<AdminCohortDetail />} />
        <Route path="users" element={<AdminUsers />} />
      </Route>
      <Route path="/faculty" element={<RequireRole role="faculty" />}>
        <Route index element={<FacultyHome />} />
        <Route path="assignments" element={<FacultyAssignments />} />
        <Route path="assignments/new" element={<AssignmentEditorPage />} />
        <Route path="assignments/:id" element={<AssignmentEditorPage />} />
        <Route path="review/:assignmentId" element={<ReviewWorkspace />} />
        <Route path="concerns" element={<ConcernsPage />} />
        <Route path="concerns/:id" element={<ConcernsPage />} />
        <Route path="cohorts/:id" element={<CohortProgressPage />} />
      </Route>
      <Route path="/student" element={<RequireRole role="student" />}>
        <Route index element={<StudentHome />} />
        <Route path="assignments/:id" element={<StudentAssignmentPage />} />
        <Route path="submissions/:id" element={<SubmissionReceiptPage />} />
        <Route path="results" element={<StudentResultsPage />} />
      </Route>
      <Route path="/head" element={<RequireRole role="head" />}>
        <Route index element={<HeadHome />} />
        <Route path="at-risk" element={<HeadAtRisk />} />
        <Route path="list/:kind" element={<HeadList />} />
        <Route path="cohorts/:id" element={<CohortProgressPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

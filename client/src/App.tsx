import { Routes, Route, Navigate, useParams } from 'react-router'
import Landing from '@/pages/Landing'
import RequireRole from '@/auth/RequireRole'
import AdminOverview from '@/pages/admin/AdminOverview'
import BatchesPage from '@/pages/admin/BatchesPage'
import BatchReport from '@/pages/admin/BatchReport'
import FacultyPage from '@/pages/admin/FacultyPage'
import FacultyReport from '@/pages/admin/FacultyReport'
import SettingsPage from '@/pages/admin/SettingsPage'
import AdminCohortDetail from '@/pages/admin/AdminCohortDetail'
import PeoplePage from '@/pages/admin/PeoplePage'
import StudentProfilePage from '@/pages/admin/StudentProfilePage'
import FacultyHome from '@/pages/faculty/FacultyHome'
import FacultyAssignments from '@/pages/faculty/FacultyAssignments'
import AssignmentEditorPage from '@/pages/faculty/create/AssignmentEditorPage'
import ReviewWorkspace from '@/pages/faculty/review/ReviewWorkspace'
import StudentHome from '@/pages/student/StudentHome'
import StudentAssignmentPage from '@/pages/student/StudentAssignmentPage'
import SubmissionReceiptPage from '@/pages/student/SubmissionReceiptPage'
import StudentResultsPage from '@/pages/student/StudentResultsPage'
import ConcernsPage from '@/pages/faculty/ConcernsPage'
import CohortProgressPage from '@/pages/CohortProgressPage'

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/admin" element={<RequireRole role="admin" />}>
        <Route index element={<AdminOverview />} />
        <Route path="batches" element={<BatchesPage />} />
        <Route path="batches/:id" element={<BatchReport />} />
        <Route path="faculty" element={<FacultyPage />} />
        <Route path="faculty/:id" element={<FacultyReport />} />
        <Route path="people" element={<PeoplePage />} />
        <Route path="people/batches/:id" element={<AdminCohortDetail />} />
        <Route path="students/:id" element={<StudentProfilePage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="cohorts" element={<Navigate to="/admin/people?tab=batches" replace />} />
        <Route path="cohorts/:id" element={<CohortRedirect />} />
        <Route path="users" element={<Navigate to="/admin/people" replace />} />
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
      {/* Round 10: the head role is retired; old links land on the admin Overview (academic head). */}
      <Route path="/head/*" element={<Navigate to="/admin" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

/** Old /admin/cohorts/:id links open the batch in People. */
function CohortRedirect() {
  const { id } = useParams()
  return <Navigate to={`/admin/people/batches/${id}`} replace />
}

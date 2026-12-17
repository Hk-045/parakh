import { Routes, Route, Navigate } from 'react-router'
import Landing from '@/pages/Landing'
import RequireRole from '@/auth/RequireRole'
import AdminHome from '@/pages/admin/AdminHome'
import FacultyHome from '@/pages/faculty/FacultyHome'
import StudentHome from '@/pages/student/StudentHome'
import HeadHome from '@/pages/head/HeadHome'

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/admin" element={<RequireRole role="admin" />}>
        <Route index element={<AdminHome />} />
      </Route>
      <Route path="/faculty" element={<RequireRole role="faculty" />}>
        <Route index element={<FacultyHome />} />
      </Route>
      <Route path="/student" element={<RequireRole role="student" />}>
        <Route index element={<StudentHome />} />
      </Route>
      <Route path="/head" element={<RequireRole role="head" />}>
        <Route index element={<HeadHome />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

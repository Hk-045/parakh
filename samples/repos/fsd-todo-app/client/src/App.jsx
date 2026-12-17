import { useState } from 'react';
import { getToken, setToken } from './api.js';
import Login from './pages/Login.jsx';
import Todos from './pages/Todos.jsx';

export default function App() {
  const [loggedIn, setLoggedIn] = useState(Boolean(getToken()));
  if (!loggedIn) return <Login onDone={() => setLoggedIn(true)} />;
  return <Todos onLogout={() => { setToken(null); setLoggedIn(false); }} />;
}

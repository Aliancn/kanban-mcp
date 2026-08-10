import { Routes, Route, Navigate, NavLink } from 'react-router-dom';
import BoardList from './components/BoardList';
import BoardDetail from './components/BoardDetail';
import Reminders from './components/Reminders';
import NotificationContainer from './components/NotificationContainer';

function App() {
  return (
    <div className="min-h-screen bg-white">
      <NotificationContainer />
      <header className="bg-gray-50 border-gray-200 shadow">
        <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between">
            <h1 className="text-3xl font-bold tracking-tight text-gray-900">MCP Kanban</h1>
            <nav className="flex space-x-4">
              <NavLink
                to="/boards"
                className={({ isActive }) =>
                  `text-sm font-medium ${isActive ? 'text-indigo-600' : 'text-gray-500 hover:text-gray-900'}`
                }
              >
                Boards
              </NavLink>
              <NavLink
                to="/reminders"
                className={({ isActive }) =>
                  `text-sm font-medium ${isActive ? 'text-indigo-600' : 'text-gray-500 hover:text-gray-900'}`
                }
              >
                Reminders
              </NavLink>
            </nav>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <Routes>
          <Route path="/" element={<Navigate to="/boards" replace />} />
          <Route path="/boards" element={<BoardList />} />
          <Route path="/boards/:boardId" element={<BoardDetail />} />
          <Route path="/reminders" element={<Reminders />} />
        </Routes>
      </main>
    </div>
  );
}

export default App;

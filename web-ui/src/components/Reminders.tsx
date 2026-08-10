import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { getReminders, setTaskReminder } from '../services/api';
import { ReminderItem } from '../types';

function relativeTime(iso: string): string {
  const diff = new Date(iso).getTime() - Date.now();
  const absSec = Math.abs(diff) / 1000;
  const fmt = (val: number, unit: string) => `${val} ${unit}${val === 1 ? '' : 's'} ${diff < 0 ? 'ago' : 'in'}`;
  if (absSec < 60) return `in ${Math.round(absSec)} seconds`;
  if (absSec < 3600) return fmt(Math.round(absSec / 60), 'minute');
  if (absSec < 86400) return fmt(Math.round(absSec / 3600), 'hour');
  if (absSec < 2592000) return fmt(Math.round(absSec / 86400), 'day');
  return fmt(Math.round(absSec / 2592000), 'month');
}

export default function Reminders() {
  const queryClient = useQueryClient();

  const { data: reminders, isLoading, error } = useQuery({
    queryKey: ['reminders'],
    queryFn: getReminders,
  });

  const clearMutation = useMutation({
    mutationFn: (taskId: string) => setTaskReminder(taskId, null),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reminders'] });
      queryClient.invalidateQueries({ queryKey: ['task'] });
    },
  });

  if (isLoading) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-indigo-500"></div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-red-50 border-l-4 border-red-400 p-4 mb-4">
        <p className="text-sm text-red-700">
          Error loading reminders: {error instanceof Error ? error.message : 'Unknown error'}
        </p>
      </div>
    );
  }

  return (
    <div className="px-4 sm:px-6 lg:px-8">
      <div className="sm:flex sm:items-center">
        <div className="sm:flex-auto">
          <h1 className="text-base font-semibold text-gray-900">
            Reminders
            {reminders && reminders.length > 0 && (
              <span className="ml-2 inline-flex items-center rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-medium text-indigo-800">
                {reminders.length}
              </span>
            )}
          </h1>
          <p className="mt-1 text-sm text-gray-500">
            Tasks with a reminder time set, across all boards. Earliest first.
          </p>
        </div>
      </div>

      {reminders && reminders.length === 0 ? (
        <div className="mt-8 text-center text-sm text-gray-500">
          No reminders set on any task.
        </div>
      ) : (
        <div className="mt-8 flow-root">
          <div className="-mx-4 -my-2 overflow-x-auto sm:-mx-6 lg:-mx-8">
            <div className="inline-block min-w-full py-2 align-middle sm:px-6 lg:px-8">
              <table className="min-w-full divide-y divide-gray-300">
                <thead>
                  <tr>
                    <th scope="col" className="py-3.5 pl-4 pr-3 text-left text-sm font-semibold text-gray-900 sm:pl-0">
                      Board
                    </th>
                    <th scope="col" className="px-3 py-3.5 text-left text-sm font-semibold text-gray-900">
                      Column
                    </th>
                    <th scope="col" className="px-3 py-3.5 text-left text-sm font-semibold text-gray-900">
                      Task
                    </th>
                    <th scope="col" className="px-3 py-3.5 text-left text-sm font-semibold text-gray-900">
                      Reminder
                    </th>
                    <th scope="col" className="px-3 py-3.5 text-left text-sm font-semibold text-gray-900">
                      Status
                    </th>
                    <th scope="col" className="relative py-3.5 pl-3 pr-4 sm:pr-0">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {reminders?.map((item: ReminderItem) => {
                    const isOverdue = new Date(item.reminder_time).getTime() < Date.now();
                    return (
                      <tr key={item.id} className={isOverdue ? 'bg-red-50' : ''}>
                        <td className="whitespace-nowrap py-4 pl-4 pr-3 text-sm font-medium text-gray-900 sm:pl-0">
                          <Link to={`/boards/${item.board_id}`} className="text-indigo-600 hover:text-indigo-900">
                            {item.board_name}
                          </Link>
                        </td>
                        <td className="whitespace-nowrap px-3 py-4 text-sm text-gray-500">
                          {item.column_name}
                        </td>
                        <td className="px-3 py-4 text-sm text-gray-900 max-w-[260px] overflow-hidden text-ellipsis">
                          {item.title}
                        </td>
                        <td className="whitespace-nowrap px-3 py-4 text-sm text-gray-700">
                          <div>{new Date(item.reminder_time).toLocaleString()}</div>
                          <div className="text-xs text-gray-400">{relativeTime(item.reminder_time)}</div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-4 text-sm">
                          {isOverdue ? (
                            <span className="inline-flex items-center rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-medium text-red-800">
                              Overdue
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-800">
                              Upcoming
                            </span>
                          )}
                        </td>
                        <td className="relative whitespace-nowrap py-4 pl-3 pr-4 text-right text-sm font-medium sm:pr-0">
                          <button
                            onClick={() => clearMutation.mutate(item.id)}
                            disabled={clearMutation.isPending && clearMutation.variables === item.id}
                            className="text-red-600 hover:text-red-900 disabled:opacity-50"
                          >
                            {clearMutation.isPending && clearMutation.variables === item.id ? 'Clearing...' : 'Clear'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

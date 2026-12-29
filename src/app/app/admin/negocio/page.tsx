import AdminSectionHub from '../_components/AdminSectionHub';
import { dailyTasksEnabled } from '@/lib/daily-tasks/server';

export default function AdminBusinessPage() {
  const actions = dailyTasksEnabled()
    ? [{ href: '/app/admin/negocio/tareas', label: 'Tareas', description: 'Organizar las tareas diarias de los asesores' }]
    : [];
  return <AdminSectionHub section="business" actions={actions} />;
}

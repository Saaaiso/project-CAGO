import { DEMO_ADMIN, http, USE_MOCK } from './client';

export interface AdminUnit {
  id: string;
  parentId: string | null;
  level: number;
  code: string;
  name: string;
}

export interface ManagedAccount {
  id: string;
  login: string;
  email: string | null;
  fullName: string;
  isActive: boolean;
  roles: string[];
  hasFullCountryAccess: boolean;
  scopes: { adminUnitId: string; code: string; name: string; level: number }[];
}

export interface CreateStaffRequest {
  login: string;
  email: string;
  fullName: string;
  password: string;
  roleCode: 'aiyl_specialist';
  adminUnitId: string;
}

const demoUnits: AdminUnit[] = [
  { id: 'demo-kg', parentId: null, level: 0, code: 'KG', name: 'Kyrgyzstan (demo)' },
  { id: 'demo-chuy', parentId: 'demo-kg', level: 1, code: 'CHUY-DEMO', name: 'Chüy Region (demo)' },
  { id: 'demo-sokuluk', parentId: 'demo-chuy', level: 2, code: 'SOKULUK-DEMO', name: 'Sokuluk District (demo)' },
  { id: 'demo-ayil', parentId: 'demo-sokuluk', level: 3, code: 'A42-DEMO', name: 'Village A42 (demo)' },
];

let demoAccounts: ManagedAccount[] = [{
  id: 'demo-admin',
  login: 'demo.admin',
  email: 'demo.admin@example.test',
  fullName: 'Demo Administrator',
  isActive: true,
  roles: ['system_admin'],
  hasFullCountryAccess: true,
  scopes: [],
}];

export async function fetchAdminUnits(): Promise<AdminUnit[]> {
  if (USE_MOCK) {
    if (!DEMO_ADMIN) throw new Error('Admin demo mode is not enabled.');
    return demoUnits;
  }
  return http<AdminUnit[]>('GET', '/api/v1/admin-units');
}

export async function fetchManagedAccounts(): Promise<ManagedAccount[]> {
  if (USE_MOCK) {
    if (!DEMO_ADMIN) throw new Error('Admin demo mode is not enabled.');
    return demoAccounts;
  }
  const response = await http<{ items: ManagedAccount[] }>('GET', '/api/v1/admin/accounts');
  return response.items;
}

export async function createStaffAccount(request: CreateStaffRequest): Promise<unknown> {
  if (USE_MOCK) {
    if (!DEMO_ADMIN) throw new Error('Admin demo mode is not enabled.');
    const unit = demoUnits.find(item => item.id === request.adminUnitId);
    if (!unit) throw new Error('Select one of the demo territories.');
    if (demoAccounts.some(account => account.login.toLowerCase() === request.login.toLowerCase()
      || (request.email && account.email?.toLowerCase() === request.email.toLowerCase()))) {
      throw new Error('Login or email is already in use.');
    }
    demoAccounts = [{
      id: `demo-staff-${Date.now()}`,
      login: request.login,
      email: request.email || null,
      fullName: request.fullName,
      isActive: true,
      roles: [request.roleCode],
      hasFullCountryAccess: false,
      scopes: [{ adminUnitId: unit.id, code: unit.code, name: unit.name, level: unit.level }],
    }, ...demoAccounts];
    return { demo: true };
  }
  return http('POST', '/api/v1/admin/accounts', request);
}

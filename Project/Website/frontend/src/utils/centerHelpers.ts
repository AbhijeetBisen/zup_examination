export interface Student {
  id: number;
  name: string;
  roll: string;
  status: string;
  seat: string;
  match: number | null;
  referenceDescriptor?: number[];
  centerId?: number;
}

export interface CheatingAlert {
  id: string | number;
  roll: string;
  name: string;
  message: string;
  timestamp: number | string;
  incidentType?: string;
  severity?: string;
  reviewStatus?: string;
  resolutionNotes?: string;
}

export interface CenterInfo {
  id: number;
  name: string;
  location: string;
  expected: number;
  present: number;
  verified: number;
  status?: string;
}

export const STATIC_CENTERS: CenterInfo[] = [
  { id: 2, name: 'Mumbai Central - Block B', location: 'Mumbai', expected: 80, present: 45, verified: 40, status: 'Active' },
  { id: 3, name: 'Delhi Tech Arena - Hall 1', location: 'New Delhi', expected: 90, present: 62, verified: 58, status: 'Active' },
  { id: 4, name: 'Bangalore Cyberspace - Lab 3', location: 'Bengaluru', expected: 70, present: 31, verified: 28, status: 'Active' },
  { id: 5, name: 'Chennai Network Hub', location: 'Chennai', expected: 80, present: 42, verified: 39, status: 'Active' },
  { id: 6, name: 'Kolkata Exam Space - Block A', location: 'Kolkata', expected: 100, present: 54, verified: 50, status: 'Active' },
];

const DEMO_NAMES = [
  'Amit Sharma', 'Priya Patel', 'Rajesh Kumar', 'Sneha Reddy', 'Vikram Singh',
  'Ananya Iyer', 'Sanjay Gupta', 'Deepika Rao', 'Arjun Mehta', 'Kriti Joshi',
  'Rahul Verma', 'Neha Nair', 'Aditya Mishra', 'Ritu Choudhary', 'Gaurav Sen',
  'Pooja Das', 'Sandeep Gill', 'Shreya Bose', 'Rohan Dixit', 'Tanvi Kapoor',
  'Abhishek Roy', 'Meera Krishnan', 'Jatin Solanki', 'Divya Saxena', 'Varun Joshi',
  'Nisha Prasad', 'Karan Khanna', 'Anjali Malhotra', 'Pranav Shah', 'Simran Kaur'
];

export function generateMockStudentsForCenter(centerId: number): Student[] {
  const center = STATIC_CENTERS.find((c) => c.id === centerId);
  if (!center) return [];
  const list: Student[] = [];
  const code = center.location.substring(0, 3).toUpperCase();
  for (let i = 1; i <= center.present; i++) {
    const isVerified = i <= center.verified;
    const name = DEMO_NAMES[(i - 1) % DEMO_NAMES.length];
    list.push({
      id: centerId * 1000 + i,
      name,
      roll: `CS-2026-${code}-${String(i).padStart(3, '0')}`,
      seat: `${String.fromCharCode(65 + (i % 6))}-${10 + (i % 20)}`,
      status: isVerified ? 'verified' : 'pending',
      match: isVerified ? 85 + (i % 15) : null
    });
  }
  return list;
}

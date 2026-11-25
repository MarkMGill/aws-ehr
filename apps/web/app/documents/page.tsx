import { DocumentsWorkspace } from '@/components/documents-workspace';

// This server page reads the optional chart ID from links in the patient list.
// The interactive component runs in the browser and loads permitted charts via
// the existing session-protected API; this query string is not authorization.
export default function DocumentsPage({ searchParams }: { searchParams: { patientId?: string } }) {
  return <DocumentsWorkspace initialPatientId={typeof searchParams.patientId === 'string' ? searchParams.patientId : ''} />;
}

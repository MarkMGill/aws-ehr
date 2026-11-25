'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { useAuthStore } from '@/lib/store';
import type { DocumentRecord, PatientRecord } from '@/lib/types';

// An upload intent is a pending database document plus a temporary S3 form.
// The upload URL/fields authorize that one transfer, not general bucket access.
interface UploadIntent {
  document: DocumentRecord;
  upload: { url: string; fields: Record<string, string> };
}
const types = new Set(['application/pdf', 'image/png', 'image/jpeg']);
const categories = ['lab', 'care-plan', 'referral', 'other'];

function sizeLabel(bytes: number | null) { return bytes === null ? '—' : `${(bytes / 1024).toFixed(1)} KB`; }

/**
 * Browser flow: request an intent -> POST FormData directly to S3 -> ask Express
 * to verify it -> refresh the chart's document list. TanStack Query handles API
 * loading/error/cache state; Zustand supplies the already loaded user profile.
 */
export function DocumentsWorkspace({ initialPatientId }: { initialPatientId: string }) {
  const queryClient = useQueryClient();
  const user = useAuthStore((state) => state.user);
  const [selectedPatient, setSelectedPatient] = useState(initialPatientId);
  const [file, setFile] = useState<File | null>(null);
  const [category, setCategory] = useState('other');
  const [phase, setPhase] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const patients = useQuery({ queryKey: ['patients'], queryFn: () => api.get<PatientRecord[]>('/patients') });
  // Only offer charts returned by the protected patients API. A patientId in the
  // page URL is a selection hint; the backend still enforces permissions on every
  // request. Include the selected chart in the document query's cache key.
  const patientId = patients.data?.find((patient) => patient.id === selectedPatient)?.id ?? patients.data?.[0]?.id ?? '';
  const documents = useQuery({
    queryKey: ['documents', patientId],
    queryFn: () => api.get<DocumentRecord[]>(`/documents?patientId=${encodeURIComponent(patientId)}`),
    enabled: Boolean(patientId),
  });

  // A mutation performs work initiated by the user. Capture the selected file
  // here and disable the chart/file inputs while this transfer is in progress.
  const upload = useMutation({
    mutationFn: async () => {
      const selected = file;
      if (!selected || !patientId) throw new Error('Choose a patient and a file.');
      if (!types.has(selected.type) || selected.size <= 0 || selected.size > 10 * 1024 * 1024) {
        throw new Error('Choose a PDF, PNG, or JPEG file up to 10 MB.');
      }
      // Step 1: send only metadata to our API. Browser checks are for usability;
      // Express repeats validation and chooses the S3 key after checking access.
      setPhase('Preparing upload…');
      const intent = await api.post<UploadIntent>('/documents/uploads', {
        patientId, name: selected.name, category, contentType: selected.type, sizeBytes: selected.size,
      });
      // Step 2: submit the signed fields exactly as returned. Our login cookie
      // belongs to the app, so omit credentials from this separate S3 request.
      setPhase('Uploading file…');
      const form = new FormData();
      Object.entries(intent.upload.fields).forEach(([key, value]) => form.append(key, value));
      // S3 requires the file field last. Let the browser supply the boundary.
      form.append('file', selected);
      let response: Response;
      try { response = await fetch(intent.upload.url, { method: 'POST', body: form, credentials: 'omit' }); }
      catch { throw new Error('The file could not be uploaded. Check your connection and try again.'); }
      if (!response.ok) throw new Error('The file could not be uploaded. Please try again.');
      // Step 3: a successful transfer alone does not make the document available.
      // Express reads S3 metadata and a file signature before changing it to ready.
      setPhase('Verifying upload…');
      await api.post(`/documents/${intent.document.id}/complete`, {});
    },
    onSuccess: () => {
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
    },
    // Refresh even after failure: a pending row may already exist, allowing the
    // user to retry verification without uploading the same bytes a second time.
    onSettled: () => { setPhase(''); void queryClient.invalidateQueries({ queryKey: ['documents'] }); },
  });
  // Retrying confirmation is safe because the server preserves the first ready
  // version. This action does not resend the file to S3.
  const confirm = useMutation({
    mutationFn: (id: string) => api.post(`/documents/${id}/complete`, {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['documents'] }),
  });
  // Request a fresh short-lived URL only when clicked. S3's signed response
  // headers make the browser download an attachment rather than render it inline.
  const download = useMutation({
    mutationFn: (id: string) => api.post<{ url: string }>(`/documents/${id}/download`, {}),
    onSuccess: ({ url }) => window.location.assign(url),
  });

  function submit(event: FormEvent) { event.preventDefault(); upload.mutate(); }
  if (patients.isLoading) return <div className="panel">Loading patients…</div>;
  if (patients.error) return <div className="panel error-box" role="alert">{patients.error.message}</div>;

  return (
    <div className="stack">
      <header className="page-header"><div><span className="eyebrow">Patient records</span><h1>Documents</h1></div></header>
      {!patients.data?.length ? <section className="panel">No patient charts are available.</section> : <>
        <section className="panel">
          <label>Patient
            <select value={patientId} onChange={(event) => { setSelectedPatient(event.target.value); upload.reset(); confirm.reset(); download.reset(); }} disabled={upload.isPending}>
              {patients.data.map((patient) => <option key={patient.id} value={patient.id}>{patient.firstName} {patient.lastName} · {patient.mrn}</option>)}
            </select>
          </label>
        </section>
        <section className="panel">
          <h2>Upload a document</h2>
          <p>Choose a PDF, PNG, or JPEG file up to 10 MB for this patient’s chart.</p>
          <form onSubmit={submit}>
            <div className="form-grid">
              <label>Category<select value={category} onChange={(event) => setCategory(event.target.value)} disabled={upload.isPending}>
                {categories.map((value) => <option key={value} value={value}>{value === 'care-plan' ? 'Care plan' : value[0].toUpperCase() + value.slice(1)}</option>)}
              </select></label>
              <label>File<input ref={fileInput} type="file" accept=".pdf,.png,.jpg,.jpeg" required disabled={upload.isPending} onChange={(event) => { setFile(event.target.files?.[0] ?? null); upload.reset(); }} /></label>
            </div>
            <button className="button primary" disabled={upload.isPending || !file} type="submit">{upload.isPending ? phase : 'Upload document'}</button>
            <div aria-live="polite">
              {upload.isSuccess ? <p>Document uploaded and verified.</p> : null}
              {upload.error ? <p className="error-text" role="alert">{upload.error.message} If the file uploaded but verification was interrupted, use “Verify upload” below.</p> : null}
            </div>
          </form>
        </section>
        <section className="panel">
          <h2>Chart documents</h2>
          {documents.isLoading ? <p>Loading documents…</p> : documents.error ? <p className="error-text" role="alert">{documents.error.message}</p> : !documents.data?.length ? <p>No documents have been added to this chart.</p> :
            <div className="document-table"><table>
              <thead><tr><th>File</th><th>Category</th><th>Size</th><th>Added</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>{documents.data.map((document) => <tr key={document.id}>
                <td>{document.name}</td><td>{document.category}</td><td>{sizeLabel(document.sizeBytes)}</td>
                <td>{new Date(document.uploadedAt).toLocaleDateString()}</td>
                <td>{document.status === 'ready' ? 'Available' : document.status === 'sample' ? 'Sample record' : 'Awaiting verification'}</td>
                <td>{document.status === 'ready' ? <button className="button secondary" type="button" disabled={download.isPending} onClick={() => download.mutate(document.id)}>Download</button> : document.status === 'pending' && (document.uploadedBy === user?.id || user?.role === 'admin') ? <button className="button secondary" type="button" disabled={confirm.isPending || upload.isPending} onClick={() => confirm.mutate(document.id)}>Verify upload</button> : document.status === 'sample' ? 'No file attached' : 'Upload in progress'}</td>
              </tr>)}</tbody>
            </table></div>}
          {confirm.error ? <p className="error-text" role="alert">{confirm.error.message}</p> : null}
          {download.error ? <p className="error-text" role="alert">{download.error.message}</p> : null}
        </section>
      </>}
    </div>
  );
}

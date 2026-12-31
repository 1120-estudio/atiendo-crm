"use client";

import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CATEGORIAS, type ArquivoComercial, type CategoriaArquivo } from "@/lib/arquivos-comerciais/contrato";

const labels = {
  es: {
    title: "Biblioteca de archivos comerciales", description: "Catálogos PDF, fichas técnicas, imágenes QR, fotos y videos que el agente puede adjuntar. Los archivos solo se comparten si están aprobados y se habilita la capacidad Consultar archivos comerciales en el agente.",
    titleField: "Nombre del archivo comercial", descriptionField: "Palabras clave y descripción (qué contiene y cuándo enviarlo)", category: "Categoría",
    file: "Archivo", upload: "Subir archivo", save: "Guardar cambios", cancel: "Cancelar", loading: "Cargando biblioteca…", empty: "Todavía no hay archivos comerciales.",
    download: "Descargar y revisar", approved: "Aprobado", inactive: "No aprobado", approve: "Aprobar para envío", deactivate: "Desactivar", edit: "Editar", delete: "Eliminar",
    deleteTitle: "¿Eliminar archivo de la biblioteca?", deleteDesc: "El agente ya no podrá enviar este archivo. Las copias enviadas anteriormente permanecen en sus conversaciones.", formats: "PDF hasta 50 MB, JPG/PNG hasta 5 MB, MP4 hasta 16 MB, TXT/CSV hasta 2 MB. Para pagos, solo JPG/PNG.",
    review: "Antes de aprobar, verifica que el archivo y sus datos sean correctos y autorizados para compartir con clientes.",
    uploadOk: "Archivo cargado. Revisa los datos y apruébalo para que el agente pueda enviarlo.", saved: "Biblioteca actualizada.", error: "No se pudo completar la operación.",
    search: "Buscar por nombre o categoría", enableConfirm: "¿Confirmas que este archivo es correcto y puede enviarse a los clientes de esta empresa?",
    categories: { catalogo: "Catálogo", pagamento: "Pago / código QR", ficha_tecnica: "Ficha técnica", outro: "Otro archivo" },
  },
  pt: {
    title: "Biblioteca de arquivos comerciais", description: "Catálogos PDF, fichas técnicas, imagens QR, fotos e vídeos que o agente pode anexar. Só arquivos aprovados são compartilhados; habilite a capacidade Consultar arquivos comerciais no agente.",
    titleField: "Nome do arquivo comercial", descriptionField: "Palavras-chave e descrição (o que contém e quando enviar)", category: "Categoria",
    file: "Arquivo", upload: "Enviar arquivo", save: "Salvar alterações", cancel: "Cancelar", loading: "Carregando biblioteca…", empty: "Ainda não há arquivos comerciais.",
    download: "Baixar e conferir", approved: "Aprovado", inactive: "Não aprovado", approve: "Aprovar para envio", deactivate: "Desativar", edit: "Editar", delete: "Excluir",
    deleteTitle: "Excluir arquivo da biblioteca?", deleteDesc: "O agente não poderá mais enviar este arquivo. Cópias enviadas anteriormente permanecem nas conversas.", formats: "PDF até 50 MB, JPG/PNG até 5 MB, MP4 até 16 MB, TXT/CSV até 2 MB. Para pagamento, apenas JPG/PNG.",
    review: "Antes de aprovar, confirme que o arquivo e seus dados estão corretos e autorizados para envio a clientes.",
    uploadOk: "Arquivo carregado. Confira os dados e aprove para que o agente possa enviá-lo.", saved: "Biblioteca atualizada.", error: "Não foi possível concluir a operação.",
    search: "Buscar por nome ou categoria", enableConfirm: "Confirma que o arquivo é correto e pode ser enviado aos clientes desta empresa?",
    categories: { catalogo: "Catálogo", pagamento: "Pagamento / código QR", ficha_tecnica: "Ficha técnica", outro: "Outro arquivo" },
  },
  en: {
    title: "Commercial file library", description: "PDF catalogs, technical sheets, QR images, photos and videos your agent can attach. Only approved files are shared; enable the commercial file search capability on the agent.",
    titleField: "Commercial file title", descriptionField: "Keywords and description (what it contains and when to send)", category: "Category",
    file: "File", upload: "Upload file", save: "Save changes", cancel: "Cancel", loading: "Loading library…", empty: "There are no commercial files yet.",
    download: "Download and review", approved: "Approved", inactive: "Not approved", approve: "Approve for sending", deactivate: "Deactivate", edit: "Edit", delete: "Delete",
    deleteTitle: "Delete file from library?", deleteDesc: "The agent can no longer send this file. Previously sent copies remain in their conversations.", formats: "PDF up to 50 MB, JPG/PNG up to 5 MB, MP4 up to 16 MB, TXT/CSV up to 2 MB. Payment files must be JPG/PNG.",
    review: "Before approving, verify the file and its details are correct and authorized for sharing with customers.",
    uploadOk: "File uploaded. Review the details and approve it before the agent can send it.", saved: "Library updated.", error: "Could not complete the operation.",
    search: "Search by title or category", enableConfirm: "Confirm this file is correct and may be sent to this company's customers?",
    categories: { catalogo: "Catalog", pagamento: "Payment / QR code", ficha_tecnica: "Technical sheet", outro: "Other file" },
  },
};

const API = "/api/v1/commercial-assets";
type Draft = { titulo: string; descricao: string; categoria: CategoriaArquivo };
const emptyDraft: Draft = { titulo: "", descricao: "", categoria: "catalogo" };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, cache: "no-store" });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error?.message || "Error");
  return json.data;
}

export function CommercialAssetsClient({ idioma, organizationName }: { idioma: string; organizationName: string }) {
  const t = idioma === "es" ? labels.es : idioma === "pt-BR" ? labels.pt : labels.en;
  const [files, setFiles] = useState<ArquivoComercial[]>([]);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [editing, setEditing] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ArquivoComercial | null>(null);
  const [pendingApprove, setPendingApprove] = useState<ArquivoComercial | null>(null);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let mounted = true;
    request<ArquivoComercial[]>(API)
      .then(data => { if (mounted) setFiles(data); })
      .catch(() => { if (mounted) setLoadError(true); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    try {
      const data = new FormData(form);
      const item = editing
        ? await request<ArquivoComercial>(`${API}/${editing}`, {
            method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft),
          })
        : await request<ArquivoComercial>(API, { method: "POST", body: data });
      setFiles(prev => editing ? prev.map(f => f.id === item.id ? item : f) : [item, ...prev]);
      toast.success(editing ? t.saved : t.uploadOk);
      setEditing(null); setDraft(emptyDraft); form.reset();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t.error);
    } finally {
      setBusy(false);
    }
  }

  async function setActive(item: ArquivoComercial, ativo: boolean) {
    setBusy(true);
    try {
      const updated = await request<ArquivoComercial>(`${API}/${item.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ativo }),
      });
      setFiles(prev => prev.map(f => f.id === updated.id ? updated : f));
      toast.success(t.saved);
    } catch (e) { toast.error(e instanceof Error ? e.message : t.error); }
    finally { setBusy(false); setPendingApprove(null); }
  }

  async function remove(item: ArquivoComercial) {
    setBusy(true);
    try {
      await request(`${API}/${item.id}`, { method: "DELETE" });
      setFiles(prev => prev.filter(f => f.id !== item.id));
      if (editing === item.id) { setEditing(null); setDraft(emptyDraft); }
      toast.success(t.saved);
    } catch (e) { toast.error(e instanceof Error ? e.message : t.error); }
    finally { setBusy(false); setPendingDelete(null); }
  }

  const visibles = files.filter(f => `${f.titulo} ${f.descricao} ${f.nome_arquivo} ${t.categories[f.categoria]}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <main className="mx-auto w-full max-w-5xl space-y-6 p-6" data-testid="commercial-assets">
      <header>
        <p className="text-sm text-muted-foreground">{organizationName}</p>
        <h1 className="text-2xl font-semibold">{t.title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t.description}</p>
      </header>
      <form onSubmit={submit} className="space-y-4 rounded-lg border p-4">
        <label className="block space-y-1 text-sm font-medium">
          {t.titleField}
          <Input name="titulo" required minLength={2} maxLength={120} value={draft.titulo} onChange={e => setDraft(d => ({ ...d, titulo: e.target.value }))} />
        </label>
        <label className="block space-y-1 text-sm font-medium">
          {t.descriptionField}
          <Textarea name="descricao" maxLength={600} value={draft.descricao} onChange={e => setDraft(d => ({ ...d, descricao: e.target.value }))} />
        </label>
        <label className="block space-y-1 text-sm font-medium">
          {t.category}
          <select name="categoria" className="block w-full rounded-md border bg-background p-2" value={draft.categoria} onChange={e => setDraft(d => ({ ...d, categoria: e.target.value as CategoriaArquivo }))}>
            {CATEGORIAS.map(c => <option key={c} value={c}>{t.categories[c]}</option>)}
          </select>
        </label>
        {!editing && <label className="block space-y-1 text-sm font-medium">
          {t.file}
          <Input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png,.mp4,.txt,.csv" required />
          <span className="block text-xs text-muted-foreground">{t.formats}</span>
        </label>}
        <div className="flex gap-2">
          <Button type="submit" disabled={busy}>{editing ? t.save : t.upload}</Button>
          {editing && <Button type="button" variant="outline" onClick={() => { setEditing(null); setDraft(emptyDraft); }}>{t.cancel}</Button>}
        </div>
      </form>
      <Input placeholder={t.search} aria-label={t.search} value={search} onChange={e => setSearch(e.target.value)} />
      <section>
        <p className="mb-3 text-sm text-muted-foreground">{t.review}</p>
        {loading ? <p>{t.loading}</p> : loadError ? <p role="alert">{t.error}</p> : visibles.length === 0 ? <p>{t.empty}</p> :
          <ul className="divide-y rounded-lg border">
            {visibles.map(f => (
              <li key={f.id} className="flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center">
                <div className="min-w-0">
                  <div className="break-words font-medium">{f.titulo}</div>
                  <div className="break-words text-sm text-muted-foreground">{t.categories[f.categoria]} · {f.nome_arquivo} · {(f.size_bytes / (1024 * 1024)).toFixed(2)} MB</div>
                  {f.descricao && <div className="break-words text-xs text-muted-foreground">{f.descricao}</div>}
                  <div className={f.ativo ? "mt-1 text-sm text-green-700 dark:text-green-400" : "mt-1 text-sm text-muted-foreground"}>{f.ativo ? t.approved : t.inactive}</div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button asChild size="sm" variant="outline"><a href={`${API}/${f.id}`} download>{t.download}</a></Button>
                  <Button size="sm" variant={f.ativo ? "outline" : "default"} disabled={busy} onClick={() => f.ativo ? void setActive(f, false) : setPendingApprove(f)}>{f.ativo ? t.deactivate : t.approve}</Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => { setEditing(f.id); setDraft({ titulo: f.titulo, descricao: f.descricao, categoria: f.categoria }); }}>{t.edit}</Button>
                  <Button size="sm" variant="destructive" disabled={busy} onClick={() => setPendingDelete(f)}>{t.delete}</Button>
                </div>
              </li>
            ))}
          </ul>}
      </section>
      <AlertDialog open={pendingApprove !== null} onOpenChange={open => { if (!open && !busy) setPendingApprove(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>{t.approve}</AlertDialogTitle><AlertDialogDescription>{pendingApprove?.titulo} · {t.enableConfirm}</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel disabled={busy}>{t.cancel}</AlertDialogCancel><Button disabled={busy} onClick={() => pendingApprove && void setActive(pendingApprove, true)}>{t.approve}</Button></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={pendingDelete !== null} onOpenChange={open => { if (!open && !busy) setPendingDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>{t.deleteTitle}</AlertDialogTitle><AlertDialogDescription>{t.deleteDesc}</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel disabled={busy}>{t.cancel}</AlertDialogCancel><Button variant="destructive" disabled={busy} onClick={() => pendingDelete && void remove(pendingDelete)}>{t.delete}</Button></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}

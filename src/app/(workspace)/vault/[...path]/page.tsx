import { NoteDocumentPageClient } from "@/components/vault/NoteDocumentPageClient";

interface NotePageProps {
  params: Promise<{ path: string[] }>;
}

export default async function NotePage({ params }: NotePageProps) {
  const { path } = await params;
  const fullPath = path.join("/");
  const notePath = fullPath.endsWith(".md") ? fullPath : `${fullPath}.md`;

  return <NoteDocumentPageClient path={notePath} />;
}

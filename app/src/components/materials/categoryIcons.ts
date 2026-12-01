import {
  Archive,
  BookOpen,
  Code2,
  File,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
  Presentation,
} from 'lucide-react';
import type { FileCategory } from '@/services/materialUtils';

export function getCategoryIcon(category: FileCategory) {
  switch (category) {
    case 'pdf':
    case 'document':
    case 'text':
      return FileText;
    case 'presentation':
      return Presentation;
    case 'spreadsheet':
      return FileSpreadsheet;
    case 'image':
      return ImageIcon;
    case 'video':
      return Film;
    case 'audio':
      return Music;
    case 'code':
      return Code2;
    case 'ebook':
      return BookOpen;
    case 'archive':
      return Archive;
    default:
      return File;
  }
}

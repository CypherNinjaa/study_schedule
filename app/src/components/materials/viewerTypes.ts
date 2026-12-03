import type { FSFileHandle } from '@/services/fileStorage';
import type { GoogleDriveLinkKind } from '@/services/materialUtils';

export interface MaterialViewerTarget {
  materialId?: string;
  title: string;
  fileName: string;
  fileSize?: number;
  mimeType?: string;
  subjectCode?: string;
  subjectColor?: string;
  driveFileId?: string | null;
  driveWebViewLink?: string | null;
  driveLinkKind?: GoogleDriveLinkKind;
  localHandle?: FSFileHandle | null;
  fullPath?: string | null;
}

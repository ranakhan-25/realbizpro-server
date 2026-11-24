import type { ShareProject } from '../models/share-project/share-project.model';
import type { ShareUser } from '../models/share-user/share-user.model';

export interface ShareProjectCompareAttributes {
  id: number;
  uuid: string;
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date;
  userId: number;
  projectId: string;
  project?: ShareProject;
  user?: ShareUser;
}

export interface ShareProjectCompareCreationAttributes {
  userId: number;
  projectId: string;
}

export type ShareProjectCompareUpdateAttributes = Partial<ShareProjectCompareCreationAttributes>;

export interface ShareProjectCompareWithRelations extends ShareProjectCompareAttributes {
  project?: ShareProject;
  user?: ShareUser;
}

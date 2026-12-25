import { EntityManager } from 'typeorm';
import { EpsNode } from '../eps/eps.entity';

export function getWoProjectTree(manager: EntityManager, projectId: number): Promise<EpsNode[]> {
  return manager.query(
    `WITH RECURSIVE tree AS (
       SELECT id,name,type,"parentId" FROM eps_node WHERE id=$1
       UNION
       SELECT n.id,n.name,n.type,n."parentId" FROM eps_node n JOIN tree t ON n."parentId"=t.id
     ) SELECT * FROM tree`,
    [projectId],
  );
}

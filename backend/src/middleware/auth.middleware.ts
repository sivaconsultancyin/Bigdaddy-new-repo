import { Request, Response, NextFunction } from 'express';
import { UserRole } from '../../../shared/src/types';
import { backendWalletService } from '../services/wallet.service';

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    username: string;
    role: UserRole;
    parentId: string | null;
  };
}

export async function authenticateJWT(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid authentication token' });
  }

  const token = authHeader.slice(7).trim();
  const verifiedUser = await backendWalletService.verifySessionToken(token);
  if (!verifiedUser || !Object.values(UserRole).includes(verifiedUser.role)) {
    return res.status(401).json({ error: 'Expired or invalid authentication token' });
  }

  req.user = verifiedUser;
  return next();
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Access denied. Role ${req.user.role} does not have required permissions.`,
      });
    }

    next();
  };
}

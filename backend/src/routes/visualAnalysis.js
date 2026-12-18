import { Router } from 'express';
import { parseFrameInput } from '../adapters/frameInputAdapter.js';
import { analyzeCookingFrame } from '../services/visualAnalysisService.js';

const visualAnalysisRouter = Router();

visualAnalysisRouter.post('/analyze', async (req, res, next) => {
  try {
    const normalizedInput = parseFrameInput(req.body);
    const result = await analyzeCookingFrame(normalizedInput);
    res.status(200).json({ ok: true, ...result });
  } catch (err) {
    next(err);
  }
});

export default visualAnalysisRouter;

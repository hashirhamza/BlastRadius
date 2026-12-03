import { Router, type IRouter } from "express";
import healthRouter from "./health";
import auditsRouter from "./audits";

const router: IRouter = Router();

router.use(healthRouter);
router.use(auditsRouter);

export default router;

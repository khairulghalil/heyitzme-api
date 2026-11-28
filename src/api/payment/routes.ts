import { Router, urlencoded } from 'express';
import { requireAuth } from '../../middleware/auth';
import { createCheckout, getPaymentStatus, listPaymentGateways, receiveBillplzCallback } from './controller';

const router = Router();

router.post('/checkout', requireAuth, createCheckout);
router.get('/gateways', requireAuth, listPaymentGateways);
router.post('/webhook', urlencoded({ extended: false }), receiveBillplzCallback);
router.get('/status/:billId', requireAuth, getPaymentStatus);

export default router;

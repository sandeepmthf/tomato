-- Critical business invariants enforced at the database level.
-- These protect against application-level races: multiple workers, concurrent accepts,
-- duplicate dispatch jobs, and capacity oversubscription.

-- At most ONE pending offer per order. Blocks duplicate concurrent dispatch offers.
CREATE UNIQUE INDEX uniq_pending_offer_per_order
  ON dispatch_offers (order_id)
  WHERE status = 'PENDING';

-- At most ONE accepted offer per order.
CREATE UNIQUE INDEX uniq_accepted_offer_per_order
  ON dispatch_offers (order_id)
  WHERE status = 'ACCEPTED';

-- At most ONE active assignment per order. The authoritative no-double-assignment guard.
CREATE UNIQUE INDEX uniq_active_assignment_per_order
  ON rider_assignments (order_id)
  WHERE status = 'ACTIVE';

-- A rider can never reserve more capacity than they have, and never go negative.
ALTER TABLE riders
  ADD CONSTRAINT chk_rider_capacity_bounds
  CHECK (reserved_capacity >= 0 AND reserved_capacity <= capacity);

-- Order items must have positive quantity and price.
ALTER TABLE order_items
  ADD CONSTRAINT chk_order_item_quantity CHECK (quantity > 0);

ALTER TABLE order_items
  ADD CONSTRAINT chk_order_item_prices CHECK (unit_price >= 0 AND line_total >= 0);

-- Order money must be non-negative.
ALTER TABLE orders
  ADD CONSTRAINT chk_order_totals CHECK (subtotal >= 0 AND delivery_fee >= 0 AND total >= 0);

-- Offer expiry must be after offer time.
ALTER TABLE dispatch_offers
  ADD CONSTRAINT chk_offer_expiry CHECK (expires_at > offered_at);
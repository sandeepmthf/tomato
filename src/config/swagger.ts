const errorResponse = {
  type: 'object',
  properties: {
    success: { type: 'boolean', example: false },
    error: {
      type: 'object',
      properties: {
        code: { type: 'string', example: 'ERROR_CODE' },
        message: { type: 'string' },
        details: { type: 'array', items: { type: 'object' } },
      },
    },
  },
};

const successResponse = {
  type: 'object',
  properties: {
    success: { type: 'boolean', example: true },
    data: { type: 'object' },
    message: { type: 'string', example: 'Success' },
  },
};

const bearerAuth = [{ bearerAuth: [] }];

export const swaggerSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live API',
    version: '1.0.0',
    description:
      'Food delivery order dispatch and live tracking platform. ' +
      'All responses use the envelope { success, data, message } or { success: false, error: { code, message } }.',
  },
  servers: [{ url: '/' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    },
    schemas: {
      Error: errorResponse,
      Success: successResponse,
    },
  },
  paths: {
    '/health': {
      get: {
        tags: ['System'],
        summary: 'Health check',
        responses: { 200: { description: 'Service healthy' } },
      },
    },
    '/api/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a new user',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password', 'name'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 8 },
                  name: { type: 'string' },
                  phone: { type: 'string' },
                  role: { type: 'string', enum: ['CUSTOMER', 'RESTAURANT', 'RIDER'] },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Registered' },
          400: { description: 'Validation failed', content: { 'application/json': { schema: errorResponse } } },
          409: { description: 'Email exists', content: { 'application/json': { schema: errorResponse } } },
        },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Login, returns JWT',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Logged in' },
          401: { description: 'Invalid credentials', content: { 'application/json': { schema: errorResponse } } },
        },
      },
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Current user',
        security: bearerAuth,
        responses: { 200: { description: 'User' }, 401: { description: 'Unauthorized' } },
      },
    },
    '/api/orders': {
      post: {
        tags: ['Orders'],
        summary: 'Create an order (idempotent)',
        security: bearerAuth,
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
            schema: { type: 'string', minLength: 8, maxLength: 128 },
            description: 'Unique key per logical request. Reusing the key with an identical payload returns the original order; a different payload is rejected with 409.',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['restaurantId', 'items', 'deliveryAddress'],
                properties: {
                  restaurantId: { type: 'string', format: 'uuid' },
                  items: {
                    type: 'array',
                    minItems: 1,
                    items: {
                      type: 'object',
                      required: ['name', 'quantity', 'unitPrice'],
                      properties: {
                        name: { type: 'string' },
                        quantity: { type: 'integer', minimum: 1 },
                        unitPrice: { type: 'number', minimum: 0 },
                      },
                    },
                  },
                  deliveryAddress: { type: 'string' },
                  deliveryLat: { type: 'number' },
                  deliveryLng: { type: 'number' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Order created (PENDING_PAYMENT)' },
          400: { description: 'Validation failed' },
          401: { description: 'Unauthorized' },
          409: { description: 'Idempotency key reuse with different payload' },
          404: { description: 'Restaurant not found' },
        },
      },
      get: {
        tags: ['Orders'],
        summary: 'List orders scoped to the authenticated role',
        description:
          'CUSTOMER sees own orders; RESTAURANT sees its restaurant orders; RIDER sees assigned orders. ADMIN uses /api/admin/orders.',
        security: bearerAuth,
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
        ],
        responses: {
          200: { description: 'Paginated role-scoped order list' },
          401: { description: 'Unauthorized' },
          403: { description: 'Role not permitted (e.g. ADMIN)' },
        },
      },
    },
    '/api/orders/{id}': {
      get: {
        tags: ['Orders'],
        summary: 'Get order details',
        security: bearerAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: { description: 'Order with items, status, assignment' },
          401: { description: 'Unauthorized' },
          403: { description: 'Not your order' },
          404: { description: 'Not found' },
        },
      },
    },
    '/api/orders/{id}/status': {
      post: {
        tags: ['Orders'],
        summary: 'Transition order status',
        description:
          'Legal transitions: PENDING_PAYMENT->PLACED (payment webhook only), PLACED->ACCEPTED (restaurant), ' +
          'ACCEPTED->READY (restaurant), READY->PICKED_UP (rider), PICKED_UP->DELIVERED (rider). ' +
          'Cancellation allowed only before READY by the customer or by admin.',
        security: bearerAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['status'],
                properties: {
                  status: {
                    type: 'string',
                    enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
                  },
                  reason: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Transition applied' },
          400: { description: 'Validation failed' },
          403: { description: 'Actor not allowed to perform transition' },
          409: { description: 'Illegal transition' },
          422: { description: 'Cancellation not allowed in current state' },
        },
      },
    },
    '/api/orders/{id}/track': {
      get: {
        tags: ['Tracking'],
        summary: 'Track an order (SSE stream of location/status/ETA events)',
        description:
          'Server-Sent Events endpoint. Emits LOCATION_UPDATED, ORDER_STATUS_CHANGED and ETA_UPDATED events. ' +
          'Socket.IO is also available on the same server at path /socket.io for the same events.',
        security: bearerAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: { description: 'SSE stream (text/event-stream)' },
          401: { description: 'Unauthorized' },
          403: { description: 'Not authorized to track this order' },
        },
      },
    },
    '/api/riders/{id}/location': {
      post: {
        tags: ['Riders'],
        summary: 'Update rider GPS location',
        security: bearerAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['lat', 'lng'],
                properties: {
                  lat: { type: 'number', minimum: -90, maximum: 90 },
                  lng: { type: 'number', minimum: -180, maximum: 180 },
                  timestamp: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Location recorded' },
          400: { description: 'Invalid coordinates or timestamp' },
          403: { description: 'Riders may only update their own location' },
        },
      },
    },
    '/api/riders/{id}/offers': {
      get: {
        tags: ['Riders'],
        summary: 'List active offers for a rider',
        security: bearerAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: {
            description: 'Active unexpired offers',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        offers: {
                          type: 'array',
                          items: {
                            type: 'object',
                            properties: {
                              offer_id: { type: 'string', format: 'uuid' },
                              order_id: { type: 'string', format: 'uuid' },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          403: { description: 'Riders may only list their own offers' },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        tags: ['Riders'],
        summary: 'Accept a dispatch offer',
        description:
          'Atomically verifies ownership, PENDING state, expiry, order eligibility and capacity. ' +
          'Late acceptance (after expiresAt) returns 409 OFFER_EXPIRED.',
        security: bearerAuth,
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'offerId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          200: { description: 'Offer accepted, order assigned' },
          404: { description: 'Offer not found' },
          409: { description: 'Offer expired / already responded / order assigned' },
        },
      },
    },
    '/api/payments/webhook': {
      post: {
        tags: ['Payments'],
        summary: 'Payment provider webhook',
        description:
          'Requires X-Signature header: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, `${timestamp}.${rawBody}`)>. ' +
          'Stale timestamps (>5min) and replayed event ids are rejected. Only a verified payment.success for the ' +
          'exact order amount/currency transitions the order to PLACED.',
        parameters: [
          {
            name: 'X-Signature',
            in: 'header',
            required: true,
            schema: { type: 'string', example: 't=1700000000,v1=abc123...' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['id', 'type', 'data'],
                properties: {
                  id: { type: 'string', description: 'Unique event id (replay protection)' },
                  type: { type: 'string', example: 'payment.success' },
                  data: {
                    type: 'object',
                    properties: {
                      orderId: { type: 'string', format: 'uuid' },
                      amount: { type: 'number' },
                      currency: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Event processed (or duplicate acknowledged)' },
          400: { description: 'Invalid payload or signature' },
          401: { description: 'Missing/invalid/stale signature' },
          404: { description: 'Order not found' },
          409: { description: 'Amount mismatch or order not payable' },
        },
      },
    },
    '/api/support/ask': {
      post: {
        tags: ['Support'],
        summary: 'Ask the AI support assistant about an order',
        description:
          'Grounded assistant. Tools read real order/rider/ETA data from the database. ' +
          'If the LLM provider is unavailable, a deterministic grounded answer is returned.',
        security: bearerAuth,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['question'],
                properties: {
                  question: { type: 'string', example: 'Where is my order?' },
                  orderId: { type: 'string', format: 'uuid' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Grounded answer with sources' },
          400: { description: 'Validation failed' },
          401: { description: 'Unauthorized' },
          403: { description: 'Order does not belong to caller' },
          404: { description: 'Order not found' },
        },
      },
    },
    '/api/eval/actors': {
      post: {
        tags: ['Eval'],
        summary: 'Seed eval actors (only when ENABLE_EVAL_ENDPOINTS=true)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  riders: { type: 'integer', minimum: 0 },
                  restaurants: { type: 'integer', minimum: 0 },
                  customers: { type: 'integer', minimum: 0 },
                  near: {
                    type: 'object',
                    properties: { lat: { type: 'number' }, lng: { type: 'number' } },
                  },
                  rider_capacity: { type: 'integer', minimum: 1 },
                },
              },
            },
          },
        },
        responses: {
          201: {
            description: 'Created riders/restaurants/customers with JWT tokens',
          },
          403: { description: 'Eval endpoints disabled' },
          404: { description: 'Route not mounted when disabled' },
        },
      },
    },
    '/api/restaurants/me': {
      get: {
        tags: ['Restaurants'],
        summary: 'Own restaurant profile with menu',
        security: bearerAuth,
        responses: {
          200: { description: 'Restaurant profile' },
          404: { description: 'No profile yet' },
        },
      },
    },
    '/api/restaurants/{id}/menu': {
      get: {
        tags: ['Restaurants'],
        summary: 'Public menu (available items only)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: { description: 'Menu items' },
          404: { description: 'Restaurant not found' },
        },
      },
    },
    '/api/restaurants/{id}/menu-items': {
      post: {
        tags: ['Restaurants'],
        summary: 'Add a menu item (owner or admin)',
        security: bearerAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'price'],
                properties: {
                  name: { type: 'string' },
                  description: { type: 'string' },
                  price: { type: 'number', minimum: 0 },
                  category: { type: 'string' },
                  isAvailable: { type: 'boolean' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Created' },
          403: { description: 'Not your restaurant' },
        },
      },
    },
    '/api/restaurants/menu-items/{itemId}': {
      patch: {
        tags: ['Restaurants'],
        summary: 'Update a menu item (owner or admin)',
        security: bearerAuth,
        parameters: [{ name: 'itemId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: { description: 'Updated' }, 403: { description: 'Forbidden' }, 404: { description: 'Not found' } },
      },
      delete: {
        tags: ['Restaurants'],
        summary: 'Delete a menu item (owner or admin)',
        security: bearerAuth,
        parameters: [{ name: 'itemId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: { description: 'Deleted' }, 403: { description: 'Forbidden' }, 404: { description: 'Not found' } },
      },
    },
    '/api/riders': {
      post: {
        tags: ['Riders'],
        summary: 'Create own rider profile (RIDER role only)',
        security: bearerAuth,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: {
                  name: { type: 'string' },
                  vehicleType: { type: 'string' },
                  capacity: { type: 'integer', minimum: 1, maximum: 10, default: 2 },
                },
              },
            },
          },
        },
        responses: { 201: { description: 'Profile created' }, 403: { description: 'Not a rider account' }, 409: { description: 'Profile exists' } },
      },
    },
    '/api/riders/me': {
      get: {
        tags: ['Riders'],
        summary: 'Own rider profile',
        security: bearerAuth,
        responses: { 200: { description: 'Profile' }, 404: { description: 'No profile yet' } },
      },
    },
    '/api/riders/{id}/availability': {
      post: {
        tags: ['Riders'],
        summary: 'Toggle availability (own profile or admin)',
        description: 'Going ONLINE only affects dispatch eligibility while GPS pings keep the Redis lastseen fresh; without pings the rider returns to OFFLINE after RIDER_OFFLINE_SECONDS.',
        security: bearerAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['ONLINE', 'OFFLINE'] } } },
            },
          },
        },
        responses: { 200: { description: 'Availability updated' }, 403: { description: 'Forbidden' } },
      },
    },
    '/api/riders/{id}/offers/{offerId}/reject': {
      post: {
        tags: ['Riders'],
        summary: 'Reject an offer (releases capacity, triggers re-dispatch)',
        security: bearerAuth,
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'offerId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { 200: { description: 'Rejected' }, 404: { description: 'Offer not found' }, 409: { description: 'Offer no longer pending' } },
      },
    },
    '/api/admin/metrics': {
      get: {
        tags: ['Admin'],
        summary: 'Operational metrics (ADMIN only)',
        security: bearerAuth,
        responses: { 200: { description: 'Metrics' }, 401: { description: 'Unauthorized' }, 403: { description: 'Not admin' } },
      },
    },
    '/api/admin/orders': {
      get: {
        tags: ['Admin'],
        summary: 'All orders with optional status filter (ADMIN only)',
        security: bearerAuth,
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, maximum: 200 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', default: 0 } },
        ],
        responses: { 200: { description: 'Order list' }, 403: { description: 'Not admin' } },
      },
    },
    '/api/admin/orders/{id}/delay-classification': {
      get: {
        tags: ['Admin'],
        summary: 'Delay classification for an order (ADMIN only)',
        security: bearerAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: { description: 'Classification' }, 404: { description: 'Order not found' } },
      },
    },
    '/api/admin/riders': {
      get: {
        tags: ['Admin'],
        summary: 'Rider roster with capacity info (ADMIN only)',
        security: bearerAuth,
        responses: { 200: { description: 'Riders' }, 403: { description: 'Not admin' } },
      },
    },
    '/api/admin/restaurants': {
      get: {
        tags: ['Admin'],
        summary: 'Restaurant roster with order counts (ADMIN only)',
        security: bearerAuth,
        responses: { 200: { description: 'Restaurants' }, 403: { description: 'Not admin' } },
      },
    },
    '/api/admin/offers': {
      get: {
        tags: ['Admin'],
        summary: 'Recent dispatch offers (ADMIN only)',
        security: bearerAuth,
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED'] } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 100, maximum: 500 } },
        ],
        responses: { 200: { description: 'Offers' }, 403: { description: 'Not admin' } },
      },
    },
  },
};

export type SwaggerSpec = typeof swaggerSpec;
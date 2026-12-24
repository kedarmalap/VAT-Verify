const VAT_METAFIELD_NAMESPACE = "$app:vat-verify";

type ShopifyGraphqlClient = {
  graphql: (
    query: string,
    variables?: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
};

type Logger = {
  info: (obj: unknown, msg: string) => void;
  warn: (obj: unknown, msg: string) => void;
};

type UserError = { code?: string | null; field?: string[] | null; message: string };

/**
 * Order metafields written by the checkout extension. Both are copied from the
 * cart to the order (cartToOrderCopyable) and pinned on the order page.
 */
const VAT_ORDER_METAFIELDS = [
  {
    key: "vat_number",
    name: "VAT Number",
    description: "VAT number entered at checkout",
  },
  {
    key: "vat_status",
    name: "VAT Status",
    description:
      "verified = confirmed by the EU VIES registry; unverified = could not be checked automatically (registry unavailable or non-EU number), check manually",
  },
];

/**
 * Ensures the app-owned VAT order metafield definitions exist and are pinned
 * on order pages in Shopify Admin. Safe to run on every install/reinstall.
 */
export async function ensureVatOrderMetafieldDefinition(
  shopify: ShopifyGraphqlClient,
  logger: Logger,
) {
  for (const field of VAT_ORDER_METAFIELDS) {
    await ensureDefinition(shopify, logger, field);
  }
}

async function ensureDefinition(
  shopify: ShopifyGraphqlClient,
  logger: Logger,
  field: { key: string; name: string; description: string },
) {
  try {
    const result = (await shopify.graphql(
      `#graphql
      mutation EnsureVatOrderMetafieldDefinition($definition: MetafieldDefinitionInput!) {
        metafieldDefinitionCreate(definition: $definition) {
          createdDefinition {
            id
            namespace
            key
            pinnedPosition
          }
          userErrors {
            code
            field
            message
          }
        }
      }
    `,
      {
        definition: {
          name: field.name,
          namespace: VAT_METAFIELD_NAMESPACE,
          key: field.key,
          description: field.description,
          type: "single_line_text_field",
          ownerType: "ORDER",
          pin: true,
          access: {
            admin: "MERCHANT_READ_WRITE",
          },
          capabilities: {
            cartToOrderCopyable: {
              enabled: true,
            },
          },
        },
      },
    )) as {
      metafieldDefinitionCreate?: {
        createdDefinition?: { id: string; namespace: string; key: string; pinnedPosition?: number | null } | null;
        userErrors?: UserError[];
      };
    };

    const userErrors = result.metafieldDefinitionCreate?.userErrors ?? [];
    const isAlreadyExists = (e: UserError) =>
      e.code === "TAKEN" || e.message.toLowerCase().includes("already exists");

    if (userErrors.some(isAlreadyExists)) {
      await pinExistingDefinition(shopify, logger, field.key);
      return;
    }

    if (userErrors.length > 0) {
      logger.warn({ key: field.key, userErrors }, "Failed to create VAT order metafield definition");
      return;
    }

    if (result.metafieldDefinitionCreate?.createdDefinition) {
      logger.info(
        { createdDefinition: result.metafieldDefinitionCreate.createdDefinition },
        "Created and pinned VAT order metafield definition",
      );
    }
  } catch (error) {
    logger.warn({ key: field.key, error }, "Could not ensure VAT order metafield definition");
  }
}

async function pinExistingDefinition(
  shopify: ShopifyGraphqlClient,
  logger: Logger,
  key: string,
) {
  const result = (await shopify.graphql(
    `#graphql
    mutation PinVatOrderMetafieldDefinition($identifier: MetafieldDefinitionIdentifierInput!) {
      metafieldDefinitionPin(identifier: $identifier) {
        pinnedDefinition {
          id
          namespace
          key
          pinnedPosition
        }
        userErrors {
          code
          field
          message
        }
      }
    }
  `,
    {
      identifier: {
        namespace: VAT_METAFIELD_NAMESPACE,
        key,
        ownerType: "ORDER",
      },
    },
  )) as {
    metafieldDefinitionPin?: {
      pinnedDefinition?: { id: string; namespace: string; key: string; pinnedPosition?: number | null } | null;
      userErrors?: UserError[];
    };
  };

  const userErrors = result.metafieldDefinitionPin?.userErrors ?? [];
  const alreadyPinned = userErrors.some(
    (e) => e.code === "ALREADY_PINNED" || e.message.toLowerCase().includes("already pinned"),
  );

  if (alreadyPinned) {
    return;
  }

  if (userErrors.length > 0) {
    logger.warn({ key, userErrors }, "Failed to pin VAT order metafield definition");
    return;
  }

  if (result.metafieldDefinitionPin?.pinnedDefinition) {
    logger.info(
      { pinnedDefinition: result.metafieldDefinitionPin.pinnedDefinition },
      "Pinned existing VAT order metafield definition",
    );
  }
}

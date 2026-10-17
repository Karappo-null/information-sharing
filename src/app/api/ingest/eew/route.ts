import { timingSafeEqual } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";

type EewInput = {
  ingest_id: string;
  source: string;
  event_id: string;
  serial: number | null;
  body: string;

  origin_at: string | null;
  announced_at: string;

  hypocenter: string | null;
  latitude: number | null;
  longitude: number | null;
  magnitude: number | null;
  depth_km: number | null;
  max_intensity: string | null;

  is_warning: boolean;
  is_final: boolean;
  is_cancelled: boolean;
  is_training: boolean;
  is_assumption: boolean;
};

function getBearerToken(
  request: NextRequest
): string | null {
  const authorization =
    request.headers.get("authorization");

  if (!authorization) {
    return null;
  }

  const match =
    authorization.match(/^Bearer\s+(.+)$/i);

  return match?.[1] ?? null;
}

function safeEqual(
  received: string,
  expected: string
): boolean {
  const receivedBuffer =
    Buffer.from(received);

  const expectedBuffer =
    Buffer.from(expected);

  if (
    receivedBuffer.length !==
    expectedBuffer.length
  ) {
    return false;
  }

  return timingSafeEqual(
    receivedBuffer,
    expectedBuffer
  );
}

function isValidDateString(
  value: unknown
): value is string {
  return (
    typeof value === "string" &&
    !Number.isNaN(Date.parse(value))
  );
}

function isNullableDateString(
  value: unknown
): value is string | null {
  return (
    value === null ||
    isValidDateString(value)
  );
}

function isNullableString(
  value: unknown
): value is string | null {
  return (
    value === null ||
    typeof value === "string"
  );
}

function isNullableNumber(
  value: unknown
): value is number | null {
  return (
    value === null ||
    (
      typeof value === "number" &&
      Number.isFinite(value)
    )
  );
}

function isNullableInteger(
  value: unknown
): value is number | null {
  return (
    value === null ||
    (
      typeof value === "number" &&
      Number.isInteger(value)
    )
  );
}

function validatePayload(
  input: unknown
):
  | {
      ok: true;
      data: EewInput;
    }
  | {
      ok: false;
      message: string;
    } {

  if (
    typeof input !== "object" ||
    input === null ||
    Array.isArray(input)
  ) {
    return {
      ok: false,
      message: "Payload must be an object",
    };
  }

  const value =
    input as Record<string, unknown>;

  if (
    typeof value.ingest_id !== "string" ||
    value.ingest_id.length !== 64
  ) {
    return {
      ok: false,
      message: "Invalid ingest_id",
    };
  }

  if (
    !/^[0-9a-f]{64}$/.test(
      value.ingest_id
    )
  ) {
    return {
      ok: false,
      message:
        "ingest_id must be a SHA-256 hex string",
    };
  }

  if (value.source !== "wolfx") {
    return {
      ok: false,
      message: "Invalid source",
    };
  }

  if (
    typeof value.event_id !== "string" ||
    value.event_id.length === 0 ||
    value.event_id.length > 100
  ) {
    return {
      ok: false,
      message: "Invalid event_id",
    };
  }

  if (
    !isNullableInteger(value.serial)
  ) {
    return {
      ok: false,
      message: "Invalid serial",
    };
  }

  if (
    typeof value.body !== "string" ||
    value.body.length === 0 ||
    value.body.length > 10000
  ) {
    return {
      ok: false,
      message: "Invalid body",
    };
  }

  if (
    !isNullableDateString(
      value.origin_at
    )
  ) {
    return {
      ok: false,
      message: "Invalid origin_at",
    };
  }

  if (
    !isValidDateString(
      value.announced_at
    )
  ) {
    return {
      ok: false,
      message: "Invalid announced_at",
    };
  }

  if (
    !isNullableString(
      value.hypocenter
    )
  ) {
    return {
      ok: false,
      message: "Invalid hypocenter",
    };
  }

  if (
    typeof value.hypocenter === "string" &&
    value.hypocenter.length > 200
  ) {
    return {
      ok: false,
      message: "Hypocenter too long",
    };
  }

  if (
    !isNullableNumber(value.latitude) ||
    (
      value.latitude !== null &&
      (
        value.latitude < -90 ||
        value.latitude > 90
      )
    )
  ) {
    return {
      ok: false,
      message: "Invalid latitude",
    };
  }

  if (
    !isNullableNumber(value.longitude) ||
    (
      value.longitude !== null &&
      (
        value.longitude < -180 ||
        value.longitude > 180
      )
    )
  ) {
    return {
      ok: false,
      message: "Invalid longitude",
    };
  }

  if (
    !isNullableNumber(value.magnitude) ||
    (
      value.magnitude !== null &&
      (
        value.magnitude < 0 ||
        value.magnitude > 20
      )
    )
  ) {
    return {
      ok: false,
      message: "Invalid magnitude",
    };
  }

  if (
    !isNullableInteger(
      value.depth_km
    ) ||
    (
      value.depth_km !== null &&
      (
        value.depth_km < 0 ||
        value.depth_km > 1000
      )
    )
  ) {
    return {
      ok: false,
      message: "Invalid depth_km",
    };
  }

  if (
    !isNullableString(
      value.max_intensity
    )
  ) {
    return {
      ok: false,
      message: "Invalid max_intensity",
    };
  }

  const booleanFields = [
    "is_warning",
    "is_final",
    "is_cancelled",
    "is_training",
    "is_assumption",
  ] as const;

  for (const field of booleanFields) {
    if (
      typeof value[field] !== "boolean"
    ) {
      return {
        ok: false,
        message:
          `Invalid ${field}`,
      };
    }
  }

  return {
    ok: true,
    data: {
      ingest_id:
        value.ingest_id,

      source:
        value.source as string,

      event_id:
        value.event_id,

      serial:
        value.serial as number | null,

      body:
        value.body,

      origin_at:
        value.origin_at as
          string | null,

      announced_at:
        value.announced_at,

      hypocenter:
        value.hypocenter as
          string | null,

      latitude:
        value.latitude as
          number | null,

      longitude:
        value.longitude as
          number | null,

      magnitude:
        value.magnitude as
          number | null,

      depth_km:
        value.depth_km as
          number | null,

      max_intensity:
        value.max_intensity as
          string | null,

      is_warning:
        value.is_warning as boolean,

      is_final:
        value.is_final as boolean,

      is_cancelled:
        value.is_cancelled as boolean,

      is_training:
        value.is_training as boolean,

      is_assumption:
        value.is_assumption as boolean,
    },
  };
}

export async function POST(
  request: NextRequest
) {
  /*
   * 1. Ubuntu -> API 用
   *    専用トークンを確認
   */
  const expectedToken =
    process.env.INGEST_EEW_TOKEN;

  if (!expectedToken) {
    console.error(
      "INGEST_EEW_TOKEN is not configured"
    );

    return NextResponse.json(
      {
        error:
          "Server configuration error",
      },
      {
        status: 500,
      }
    );
  }

  const receivedToken =
    getBearerToken(request);

  if (
    !receivedToken ||
    !safeEqual(
      receivedToken,
      expectedToken
    )
  ) {
    return NextResponse.json(
      {
        error: "Unauthorized",
      },
      {
        status: 401,
      }
    );
  }

  /*
   * 2. JSONを解析
   */
  let rawPayload: unknown;

  try {
    rawPayload =
      await request.json();
  } catch {
    return NextResponse.json(
      {
        error: "Invalid JSON",
      },
      {
        status: 400,
      }
    );
  }

  /*
   * 3. 内容を検証
   */
  const validation =
    validatePayload(rawPayload);

  if (!validation.ok) {
    return NextResponse.json(
      {
        error:
          validation.message,
      },
      {
        status: 400,
      }
    );
  }

  const payload =
    validation.data;

  /*
   * 4. Supabase server client
   */
  const supabaseUrl =
    process.env.SUPABASE_URL ??
    process.env
      .NEXT_PUBLIC_SUPABASE_URL;

  const supabaseSecretKey =
    process.env
      .SUPABASE_SECRET_KEY;

  if (
    !supabaseUrl ||
    !supabaseSecretKey
  ) {
    console.error(
      "Supabase server credentials are not configured"
    );

    return NextResponse.json(
      {
        error:
          "Server configuration error",
      },
      {
        status: 500,
      }
    );
  }

  const supabase =
    createClient(
      supabaseUrl,
      supabaseSecretKey,
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
      }
    );

  /*
   * 5. DBへINSERT
   *
   * ingest_idにはDB側で
   * UNIQUE制約がある。
   */
  const {
    data,
    error,
  } = await supabase
    .from("eew_messages")
    .insert({
      ingest_id:
        payload.ingest_id,

      source:
        payload.source,

      event_id:
        payload.event_id,

      serial:
        payload.serial,

      body:
        payload.body,

      origin_at:
        payload.origin_at,

      announced_at:
        payload.announced_at,

      hypocenter:
        payload.hypocenter,

      latitude:
        payload.latitude,

      longitude:
        payload.longitude,

      magnitude:
        payload.magnitude,

      depth_km:
        payload.depth_km,

      max_intensity:
        payload.max_intensity,

      is_warning:
        payload.is_warning,

      is_final:
        payload.is_final,

      is_cancelled:
        payload.is_cancelled,

      is_training:
        payload.is_training,

      is_assumption:
        payload.is_assumption,
    })
    .select(
      "id, ingest_id"
    )
    .single();

  /*
   * 6. 同じ電文が再送された場合
   *
   * PostgreSQL 23505 =
   * unique_violation
   */
  if (
    error?.code === "23505"
  ) {
    return NextResponse.json(
      {
        success: true,
        duplicate: true,
        ingest_id:
          payload.ingest_id,
      },
      {
        status: 200,
      }
    );
  }

  /*
   * その他のDBエラー
   */
  if (error) {
    console.error(
      "Failed to insert EEW message:",
      {
        code: error.code,
        message: error.message,
      }
    );

    return NextResponse.json(
      {
        error:
          "Database insert failed",
      },
      {
        status: 500,
      }
    );
  }

  /*
   * 7. 新規保存成功
   */
  return NextResponse.json(
    {
      success: true,
      duplicate: false,
      id: data.id,
      ingest_id:
        data.ingest_id,
    },
    {
      status: 201,
    }
  );
}

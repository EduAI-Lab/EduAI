/** Apply course contracts derived from the Core route serializers and validators. */
export function defineCourseSchemas(schemas, requestSchemas, successSchemas, helpers) {
  const { obj, ref, arr, nullable, id, str, bool, num, date, rows } = helpers;
  // Course resource contracts mirror the enrollment and bank serializers.
  Object.assign(schemas, {
    EnrollmentRole: { enum: ["STUDENT", "TA", "INSTRUCTOR"] },
    Enrollment: obj({
      id,
      studentId: id,
      studentEmail: str,
      studentName: str,
      studentNumber: nullable(str),
      enrolledAt: nullable(date),
      isActive: bool,
      role: ref("EnrollmentRole"),
    }),
    EnrollmentCreate: obj({ userId: id, role: ref("EnrollmentRole") }, ["userId", "role"]),
    TopicAnalysisAction: {
      oneOf: [
        obj({ action: { enum: ["approve", "dismiss"] }, topicId: id }, ["action", "topicId"]),
        obj({ action: { const: "merge" }, topicId: id, intoTopicId: id }, [
          "action",
          "topicId",
          "intoTopicId",
        ]),
        obj({ action: { enum: ["retry", "suggest"] } }, ["action"]),
        obj(
          {
            action: { enum: ["approveMany", "dismissMany"] },
            topicIds: { ...arr(id), minItems: 1, maxItems: 200 },
          },
          ["action", "topicIds"],
        ),
      ],
    },
    EnrollmentUpdate: obj({ role: ref("EnrollmentRole") }, ["role"]),
    BankInput: obj(
      { name: id, description: nullable(str), topicIds: { ...arr(id), maxItems: 100 } },
      ["name"],
    ),
    BankUpdate: obj({
      name: id,
      description: nullable(str),
      topicIds: { ...arr(id), maxItems: 100 },
    }),
    BankMembership: obj({ externalQuestionId: id, source: id }, ["externalQuestionId"]),
    BankMove: obj({ targetBankId: id, source: id }, ["targetBankId"]),
    MaterialUpdate: obj({ title: id, visibleToStudents: bool, availableAt: nullable(date) }),
    InvitationCreate: obj(
      {
        email: { type: "string", format: "email" },
        name: { ...str, minLength: 2 },
        role: { enum: ["ADMIN", "UNIT_ADMIN", "INSTRUCTOR", "STUDENT"] },
        authorizedUnits: arr(str),
      },
      ["email", "role"],
    ),
  });
  Object.assign(requestSchemas, {
    "POST /api/courses/{courseId}/topic-analysis": "TopicAnalysisAction",
    "POST /api/courses/{id}/enrollments": "EnrollmentCreate",
    "PATCH /api/courses/{id}/enrollments/{enrollmentId}": "EnrollmentUpdate",
    "POST /api/courses/{courseId}/banks": "BankInput",
    "PUT /api/courses/{courseId}/banks/{bankId}": "BankUpdate",
    "POST /api/courses/{courseId}/banks/{bankId}/questions": "BankMembership",
    "POST /api/courses/{courseId}/banks/{bankId}/questions/{questionId}/move": "BankMove",
    "PATCH /api/courses/{courseId}/materials/{materialId}": "MaterialUpdate",
    "PUT /api/courses/{courseId}/materials/{materialId}": "MaterialUpdate",
    "POST /api/invitations": "InvitationCreate",
  });
  Object.assign(successSchemas, {
    "GET /api/courses/{id}/enrollments": {
      anyOf: [
        obj({ enrollments: arr(ref("Enrollment")), nextCursor: nullable(str), total: num }, [
          "enrollments",
        ]),
        obj({ enrollment: nullable(ref("Enrollment")) }, ["enrollment"]),
      ],
    },
    "POST /api/courses/{id}/enrollments": ref("Enrollment"),
    "PATCH /api/courses/{id}/enrollments/{enrollmentId}": ref("Enrollment"),
    "GET /api/courses/{courseId}/materials": obj({ materials: rows, nextCursor: nullable(str) }, [
      "materials",
      "nextCursor",
    ]),
    "PATCH /api/courses/{courseId}/materials/{materialId}": obj(
      { success: bool, material: ref("JsonObject") },
      ["success", "material"],
    ),
    "GET /api/courses/{courseId}/banks/{bankId}/questions": obj({ memberships: rows }, [
      "memberships",
    ]),
    "POST /api/invitations": obj({
      invitation: ref("JsonObject"),
      acceptUrl: str,
      emailDelivered: bool,
      emailStatus: str,
    }),
    "DELETE /api/invitations/{id}": obj({ invitation: ref("JsonObject") }, ["invitation"]),
  });
}
export function applyCourseContracts(paths, helpers) {
  const { obj, ref, id, num, rows } = helpers;
  // CSV imports accept a raw body or a browser file upload.
  paths["/api/courses/{id}/enrollments/csv"].post.requestBody = {
    required: true,
    content: {
      "text/csv": { schema: { type: "string" } },
      "multipart/form-data": {
        schema: obj({ file: { type: "string", format: "binary" } }, ["file"]),
      },
    },
  };
  paths["/api/courses/{id}/enrollments/csv"].post.responses["200"].content[
    "application/json"
  ].schema = obj({
    courseId: id,
    totalRows: num,
    imported: num,
    alreadyEnrolled: num,
    failed: num,
    errors: rows,
  });
  for (const path of [
    "/api/courses/{courseId}/materials",
    "/api/courses/{courseId}/materials/{materialId}/reprocess",
  ]) {
    const operation = paths[path].post;
    operation.responses["202"] = {
      description: "Material processing started",
      content: {
        "application/json": {
          schema: obj({ materialId: id, status: { const: "PROCESSING" } }, [
            "materialId",
            "status",
          ]),
        },
      },
    };
    delete operation.responses["200"];
    if (path.endsWith("/reprocess")) delete operation.requestBody;
  }
  const enrollmentCreate = paths["/api/courses/{id}/enrollments"].post.responses;
  enrollmentCreate["201"] = {
    description: "Enrollment created or reactivated",
    content: {
      "application/json": { schema: ref("JsonObject") },
    },
  };
  delete enrollmentCreate["200"];
  const materialDelete = paths["/api/courses/{courseId}/materials/{materialId}"].delete;
  delete materialDelete.responses["200"];
  materialDelete.responses["204"] = { description: "Material deleted" };
  const taPath = paths["/api/courses/{courseId}/tas"];
  taPath.post.responses["201"] = {
    description: "TA added",
    content: { "application/json": { schema: ref("JsonObject") } },
  };
  delete taPath.post.responses["200"];
  delete taPath.delete.responses["200"];
  taPath.delete.responses["204"] = { description: "TA removed" };
  const analysis = paths["/api/courses/{courseId}/topic-analysis"].post.responses;
  analysis["200"].content["application/json"].schema = {
    anyOf: [
      obj({ jobId: id }, ["jobId"]),
      obj({ succeeded: num, failed: num }, ["succeeded", "failed"]),
      obj({ topic: ref("JsonObject") }, ["topic"]),
    ],
  };
  analysis["202"] = {
    description: "Analysis started",
    content: { "application/json": { schema: obj({ jobId: id }, ["jobId"]) } },
  };
}

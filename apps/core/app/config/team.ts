/**
 * The EduAI roster: the landing page's Faculty grid, /team/development and
 * /team/research all read from this one list.
 *
 * How to add a person (forms to send them: docs/team-profile-templates.md):
 * 1. Append one record with the next free id. One person is one record, even
 *    when they are on both teams.
 * 2. Students set `teams`. Add "research" together with a `research` object,
 *    which needs at least one supervisor, spelled as in the faculty records.
 * 3. Put the photo in apps/core/public/ and set `image: "/name.jpg"`. With
 *    `image: ""` the card shows /anonymous.jpg.
 * 4. Add their id to the right term in TEAM_TERMS at the bottom of this file.
 * 5. Add the name to the lists (in display order) in
 *    app/tests/unit/TeamPages.test.tsx, or the tests fail.
 */

export type Team = "development" | "research";

export type ResearchProgram =
  | "Honours"
  | "Directed Studies"
  | "Undergraduate Research Award (URA)"
  | "Undergraduate Research Award (IURA)";

export interface ResearchProfile {
  programs: [ResearchProgram, ...ResearchProgram[]];
  /** Left out until the student gives one; the card then shows no topic. */
  topic?: string;
  summary?: string;
  supervisors: [string, ...string[]];
  /** Papers or posters. */
  links?: { label: string; href: string }[];
}

export interface TeamMember {
  id: number;
  role: "professor" | "student";
  name: string;
  /** Actual position/role name, shown as the roster card's corner tag, e.g. "Professor", "Developer", "Project Lead". */
  position: string;
  /** The part of the system this member owns, shown under the name, e.g. "Backend & Infra". */
  title: string;
  image: string;
  biography: string;
  contribution: string;
  techStack: string[];
  codeSnippet: string;
  imagePosition?: string;
  /** Hover line on the team pages, summarising their `contribution`. */
  highlight?: string;
  /** Students only: which team pages list them. */
  teams?: Team[];
  /** Set exactly when `teams` includes "research". */
  research?: ResearchProfile;
}

export const teamMembers: TeamMember[] = [
  {
    id: 1,
    role: "professor",
    name: "Dr. Abdallah Mohamed",
    position: "Professor",
    title: "AI Research Director",
    image: "/AA.jpg",
    biography:
      "Professor Abdallah Mohamed's expertise spans software engineering, decision support systems, and creative higher education. His research integrates optimization techniques, expert systems, and component-based software development to enhance decision-making in complex, uncertain, and dynamic environments. Beyond technical research, he is committed to advancing innovation in teaching and learning, developing new methodologies to foster creativity, engagement, and personalized learning experiences.",
    contribution:
      "Directs AI research, managing model selection and experiments with students to optimize LLM and RAG performance for EduAI.",
    techStack: ["Machine Learning", "Deep Learning", "RAG", "LLMs", "Parallel Computing"],
    codeSnippet:
      "Awarded 2023 IKBFOS Grant for innovative courseware advancing computer programming education.",
  },
  {
    id: 2,
    role: "professor",
    name: "Dr. Mostafa Mohamed",
    position: "Professor",
    title: "Backend & Infra Lead",
    image: "/MohMustafa.jpeg",
    biography:
      "Professor Mostafa Mohamed, previously an Assistant Professor of Biomedical Engineering and now a Computer Science Professor at UBCO, advances research in AI, machine learning, and medical imaging. His notable contributions include white blood cell segmentation, leukemia detection, deep learning–based scene analysis, and human cell classification. With 500+ citations and more than a dozen publications at IEEE, he integrates hardware acceleration, parallel computing, and cloud systems to enhance healthcare diagnostics.",
    contribution:
      "Leads backend development and guides students in building scalable AI infrastructure using LLMs and RAG pipelines for EduAI.",
    techStack: ["Big Data", "GPU acceleration", "Cloud Computing", "Medical Image Processing"],
    codeSnippet:
      "500+ citations pioneering AI medical image analysis, leukemia detection, and published at IEEE.",
  },
  {
    id: 3,
    role: "professor",
    name: "Dr. Fatemeh Fard",
    position: "Assistant Professor",
    title: "FARD Lab · Code LLMs",
    image: "/Fatemah.jpeg",
    biography:
      "Assistant Professor in Computer Science and Data Science at UBC Okanagan, leading the FARD Lab (Foundational AIware Research and Development). Her research focuses on AI-driven software engineering, large language models for code, and NLP applications in low-resource programming languages.",
    contribution:
      "Leads research on adapter-based fine-tuning for low-resource programming languages, exploring transfer learning techniques to improve code intelligence. She has published extensively on code summarization, code clone detection, and the intersection of AI and software development.",
    techStack: [
      "Python",
      "PyTorch",
      "Transformers",
      "HuggingFace",
      "NLP",
      "LLMs",
      "Data Visualization",
    ],
    codeSnippet:
      "from transformers import AutoModel, AutoTokenizer; model = AutoModel.from_pretrained('microsoft/codebert-base'); tokenizer = AutoTokenizer.from_pretrained('microsoft/codebert-base'); inputs = tokenizer('def example(): return True', return_tensors='pt'); outputs = model(**inputs)",
  },
  {
    id: 4,
    role: "professor",
    name: "Dr. Ramon Lawrence",
    position: "Professor",
    title: "Dept. Head · Databases",
    image: "/Ramon_Law.jpeg",
    biography:
      "Professor and Department Head of Computer Science and Data Science at UBC Okanagan. His research spans database systems, data integration, and sensor/IoT data management. He is also the founder of Unity Data Inc., the developer of UnityJDBC—a system that enables SQL queries across heterogeneous data sources.",
    contribution:
      "Directed the Distributed Database Lab, advanced query optimization algorithms, and developed the UnityJDBC driver integrating relational and NoSQL data. His work bridges academic research and industry by providing scalable database solutions and mentoring numerous software engineering students.",
    techStack: ["PostgreSQL", "MySQL", "MongoDB", "Java", "JDBC", "C/C++", "SQL Optimization"],
    codeSnippet:
      "try (Connection conn = DriverManager.getConnection(url, user, pass)) { Statement stmt = conn.createStatement(); ResultSet rs = stmt.executeQuery('SELECT * FROM students'); while (rs.next()) { System.out.println(rs.getString('name')); } }",
  },
  {
    id: 5,
    role: "student",
    name: "Ronit Buti",
    highlight:
      "Built EduAI from the ground up: sign-in, interface, backend and the pipeline that grounds answers in course files.",
    position: "Developer",
    title: "Founding Full-Stack Dev",
    image: "/ronit.jpg",
    biography:
      "Ronit is an Honours Computer Science student who built EduAI, including a provider-agnostic model registry and a pgvector-backed retrieval layer that grounds answers in uploaded course materials.",
    contribution:
      "Led full-stack development of the platform including auth, UI, backend, and RAG pipeline, while architecting extensible tool interfaces for web search and document retrieval.",
    techStack: ["React", "TypeScript", "Next.js", "Prisma", "AI SDK"],
    codeSnippet:
      "generateText({ model: 'openai/gpt-5.2', prompt: 'You are a helpful assistant.' })",
    teams: ["development"],
  },
  {
    id: 6,
    role: "student",
    name: "Stavan Shah",
    highlight: "Runs the engine room: the secure, scalable API and database behind every request.",
    position: "Developer",
    title: "Backend & API",
    image: "/Stavan.jpeg",
    imagePosition: "object-bottom",
    biography:
      "Stavan is an Honours Computer Science student specializing in AI-driven software engineering and RAG systems. He previously worked on Courseplanner, a course advising chatbot for UBC, and an automated configuration agent. His current research focuses on 'Supervisory AI' architectures, designing multi-agent systems where a secondary model validates pedagogical feedback to ensure accuracy and educational value.",
    contribution:
      "Manages the backend API and database architecture. He ensures that all server-side operations are secure, scalable, and properly integrated with the application's data models.",
    techStack: ["React", "TypeScript", "Go", "Django", "Angular", "PostgreSQL"],
    codeSnippet: "rm -rf node_modules && npm install && pray",
    teams: ["development", "research"],
    research: {
      programs: ["Honours"],
      topic: "Supervisory AI",
      summary:
        "Designing multi-agent systems where a second model validates pedagogical feedback, to ensure accuracy and educational value.",
      supervisors: ["Dr. Abdallah Mohamed"],
    },
  },
  {
    id: 7,
    role: "student",
    name: "Ahab Masud Siddiqui",
    highlight:
      "Turns walls of AI text into bite-sized steps that students with ADHD can actually take in.",
    position: "Developer",
    title: "System Design & UX",
    image: "/ahab.jpg",
    imagePosition: "object-bottom",
    biography:
      "Ahab is an International Undergraduate Research Award recipient for 2026, working on an ADHD-assistive tutoring platform for neurodivergent learners, and is a lead software developer for EduAi.",
    contribution:
      "Ahab built EduAI's assistive tutoring chatbot to rethink how answers reach students with ADHD and learning differences. It intercepts and restructures tutor responses into short, digestible chunks before students see them, quietly reducing cognitive load for the learners who need it most. He also shaped EduAI into a platform anyone across any discipline can actually use, grounding every decision in UDL principles and UBCO accessibility standards. His work spans the full stack: requirements gathering, RBAC across 3 monorepos, UI/UX redesign, and AWS Bedrock as a fallback when UBC's GPUs hit their limit.",
    techStack: ["RR7", "Node.js", "TypeScript", "PostgreSQL", "Prisma", "AWS Bedrock"],
    codeSnippet:
      "While(vibe=true) { clauding(); synthesizing();orchestrating();cultivating(); germinating(); }",
    teams: ["development", "research"],
    research: {
      programs: ["Undergraduate Research Award (IURA)"],
      topic: "ADHD-assistive tutoring",
      summary: "Working on an ADHD-assistive tutoring platform for neurodivergent learners.",
      supervisors: ["Dr. Abdallah Mohamed"],
    },
  },
  {
    id: 8,
    role: "student",
    name: "Necmi Kaan Sapoglu",
    highlight: "Laid the backend groundwork: the database and API calls that keep EduAI talking.",
    position: "Developer",
    title: "Backend & APIs",
    image: "/kaan.png",
    biography:
      "An undergraduate from Turkey with a great interest in AI used in education, as well as a personal interest in video game development. In the EduAI project, he helps develop the backend infrastructure, developing the database, and handling API calls.",
    contribution:
      "Developed backend infrastructure, managed databases, and implemented API integrations, while exploring applications of AI in education and maintaining a strong personal interest in video game development.",
    techStack: ["Backend Architecture", "Software Development", "APIs", "ReactRouter"],
    codeSnippet: "if (working == true){take a break;}else{take a break;}",
    teams: ["development"],
  },
  {
    id: 9,
    role: "student",
    name: "Ribhav Sharma",
    highlight:
      "Sharpened how EduAI learns and responds, from its core algorithms to how you interact with it.",
    position: "Developer",
    title: "Learning Systems",
    image: "/rib.jpeg",
    biography:
      "Ribhav Sharma is a 4th-year Computer Science student who has demonstrated a strong aptitude for AI and software development. He contributed to the EduAI project, focusing on enhancing the platform's learning capabilities and user-interaction framework. Ribhav brings a blend of academic rigor and hands-on development experience, making him an asset in building innovative tech solutions.",
    contribution:
      "Contributed to EduAI: improved core learning algorithms and enhanced user-interaction systems.",
    techStack: ["Java", "Python", "Machine Learning", "React", "Node.js"],
    codeSnippet: "while( internship_game == up ) {chills}",
    imagePosition: "object-center",
    teams: ["development"],
  },
  {
    id: 10,
    role: "student",
    name: "Leila Saparbek",
    highlight: "Designs the data pipelines that keep information flowing through the whole system.",
    position: "Developer",
    title: "Backend & Data Pipelines",
    image: "/Leila.jpg",
    biography:
      "Fourth-year Computer Science and Data Science student at UBC Okanagan. Interested in backend development, data pipelines, and applying machine learning to solve real-world problems.",
    contribution:
      "Volunteer Research Assistant contributing to backend infrastructure development and data architecture design. Responsible for implementing API endpoints and database integration, with a focus on designing efficient data pipelines that ensure seamless information flow throughout the system using React Router 7 and PostgreSQL.",
    techStack: ["Python", "SQL", "Node.js", "APIs", "React Router 7", "PostgreSQL"],
    codeSnippet: "while self.at(UBC): self.study() self.code() self.drink(RedBull)",
    teams: ["development"],
  },
  {
    id: 11,
    role: "student",
    name: "Mohamed Gamal Sakr",
    highlight:
      "Gave EduAI its course-material memory with RAG, and steered the project to delivery.",
    position: "Project Manager",
    title: "Lead AI Engineer & PM",
    image: "/sakr.jpg",
    biography:
      "Mohamed Gamal Sakr is an honours Computer Science student at UBC Okanagan specializing in agentic AI and machine learning. He has industry experience from a software engineering internship at Allianz and currently develops LLM-based code vulnerability tools at UBCO. As a student leader and former president-elect of the Computer Science Course Union, he has earned the Dean's List (2025) and UBC's Outstanding International Student Award (2022). His project excellence was recognized with the Database Web Development Badge (2024). He also holds professional certifications from Stanford and Harvard, focusing on applying advanced AI research to practical, real-world systems.",
    contribution:
      "Lead AI Engineer & Project Manager who integrated a Retrieval-Augmented Generation (RAG) engine and production-grade vector database into the core platform while also directing the project lifecycle — from planning and technical design to task management and team coordination — ensuring timely delivery and alignment between engineering, research, and product stakeholders.",
    techStack: ["Machine Learning", "Agentic AI", "LLMs"],
    codeSnippet: "if (hardwork) then dubs",
    teams: ["development"],
  },
  {
    id: 12,
    role: "student",
    name: "Syed Saad Ali",
    highlight:
      "Created Question Maker, so professors can spin up fresh variations of their assessments.",
    position: "Developer",
    title: "Question Maker Lead",
    image: "/saad.jpeg",
    imagePosition: "object-bottom",
    biography:
      "Syed Saad Ali is a fourth year computer science student who created the question maker project, dedicated towards assisting professors in creating assessment variations to in their respective courses. He is currently working on a research project for adaptive AI model routing, dedicated towards routing AI prompts to appropriate AI models to optimize educational value and energy use. He is keen on exploring how computer science can improve sustainable impact through well designed systems.",
    contribution:
      "Full stack development on Question Maker (Deployment, apis, tests, database, UI, components).",
    techStack: ["Docker", "React", "PostgreSQL", "Typescript", "Vibe Coding"],
    codeSnippet: "while laptop.status != 418: spawn(worktree(), agent())",
    teams: ["development", "research"],
    research: {
      programs: ["Undergraduate Research Award (URA)", "Honours"],
      topic: "Adaptive AI model routing",
      summary:
        "Researching how to route AI prompts to the most appropriate model, to optimize educational value and energy use.",
      supervisors: ["Dr. Abdallah Mohamed"],
    },
  },
  {
    id: 13,
    role: "student",
    name: "Abdullah Mohsin Naqvi",
    highlight: "Shapes the architecture under the hood that makes the core platform better to use.",
    position: "Developer",
    title: "Backend & Infra",
    image: "/abdu.png",
    biography:
      "Abdullah is a third-year Computer Science Co-op student at UBC Okanagan focused on backend and infrastructure. He built a Redis-compatible key-value store from scratch in C11 hitting over 1.3M RPS on SET/GET, and a React-based therapy booking platform that's been live in production for over a year. He recently wrapped a backend internship at Systems Limited working on cache invalidation and rate limiting, and writes about his projects at naqvi.dev.",
    contribution:
      "Worked on the core platform development and implemented backend architecture and system design features to enhance user experience on EduAI.",
    techStack: ["React", "TypeScript", "C", "Node.js", "Redis", "MongoDB"],
    codeSnippet: "if (living) { code(); } else { prompt(); }",
    teams: ["development"],
  },
  {
    id: 14,
    role: "student",
    name: "Evan Bowness",
    highlight: "Pulled the whole platform into one monorepo, then backed it with tests.",
    position: "Developer",
    title: "Systems & Architecture",
    image: "/evan.jpg",
    biography:
      "Evan is a third-year Computer Science student at UBC Okanagan interested in system design and architecture. His background includes work in the Minecraft modding community, and writing enterprise software using VB.net, Python, FastAPI, and Next.js. You can find his personal site at evanbowness.dev.",
    contribution:
      "Worked on the monorepo migration, platform centralization, backend test suites, documentation, and bugfixes.",
    techStack: ["Java", "React", "C#", "Python", "C++", "Prisma"],
    codeSnippet: "if fps != 60 { fps = 60 }",
    teams: ["development"],
  },
  {
    id: 15,
    role: "student",
    name: "Ye Thway Aung",
    highlight:
      "Built the shared UI and testing backbone, then hunted down security bugs across the system.",
    position: "Developer",
    title: "Frontend, Security & Testing",
    image: "/ye.jpeg",
    biography:
      "Ye is a fourth-year Computer Science Co-op student at UBC Okanagan. He worked as a software developer on the EduAI project, focusing on frontend, security, and testing.",
    contribution:
      "Developed the shared UI library, the testing and CI framework, and audited and fixed security bugs across the system.",
    techStack: [
      "React",
      "Node.js",
      "Python",
      "Java",
      "PostgreSQL",
      "Playwright",
      "Prisma",
      "Docker",
    ],
    codeSnippet: 'if (reviewRequested) { return "LGTM" }',
    teams: ["development"],
  },
  {
    id: 16,
    role: "student",
    name: "Al-Ameen Oludare",
    highlight: "Stress-tests the tricky parts: Canvas, question banks and access control.",
    position: "Developer",
    title: "Full-Stack & QA",
    image: "",
    biography:
      "Fourth-year Computer Science student at UBC Okanagan. Interested in full-stack development, reliable APIs, and building software that people will actually use.",
    contribution:
      "Built and hardened features across EduAI, Question Maker, and AI Tutor, including Canvas and question-bank workflows, access-control and RBAC fixes, and AI Tutor admin/lesson flows. Strengthened platform reliability with pairwise (PICT) contract tests, end-to-end workflow coverage, and CI-facing quality work so cross-app changes stay secure and mergeable.",
    techStack: ["React", "Node.js", "Python", "Java", "PostgreSQL", "Playwright", "Docker"],
    codeSnippet: "while (otherPR.merged) { pray(noConflict); }",
    teams: ["development"],
  },
  {
    id: 17,
    role: "student",
    name: "Ariq Muldi",
    highlight: "Built the machine behind the team: a workflow where nothing merges unchecked.",
    position: "Project Lead",
    title: "Engineering Standards & Review",
    image: "/ariq.jpg",
    biography:
      "Ariq Muldi is a 5th year Bachelor of Science, Honours in Computer Science, Minor in Data Science student who was the project lead for EduAI in summer of 2026. He was responsible for the team structure, delivery process, and engineering standards behind the summer build.",
    contribution:
      "Ariq led EduAI summer 2026 and built the foundation the team worked in. He set up the GitHub organization and project boards, created the Discord for fast communication between team members, and designed a review process where nothing merges without proper review and best practices. He built the system that every developer followed when it was time to do work; creating proper issues, creating descriptive pull requests, and in general, following the projects defined workflows. He also lead all the standup meetings, sprint planning meetings, meetings with professors, and meetings with the full team. This made communication between professors, 2 leads, 6 developers, and volunteers clear and kept everyone working in parallel. He was also responsible for reviewing every developers work and also acted as a senior software developer; answering any questions from the team and providing the most optimal solutions.",
    techStack: [
      "TypeScript",
      "Python",
      "React",
      "Node.js",
      "SQL",
      "Prisma",
      "Docker",
      "Google Cloud Platform",
    ],
    codeSnippet: 'if (!issue) throw new Error("no record of this work");',
    teams: ["development", "research"],
    research: {
      programs: ["Honours"],
      summary:
        "My honours thesis tests whether beginners learn programming concepts better by writing out an algorithm's steps in their own words, laid out like real code, than by using pseudocode, and how well this prepares them to understand, review and change code written by AI.",
      supervisors: ["Dr. Abdallah Mohamed"],
    },
  },
  {
    id: 18,
    role: "student",
    name: "Gwantana Kiboigo",
    highlight: "Squashes bugs across all three apps and keeps the backend and data trustworthy.",
    position: "Volunteer Developer",
    title: "Full-Stack Dev",
    image: "/gwan.jpg",
    imagePosition: "object-bottom",
    biography:
      "Gwantana Kiboigo is a Junior Computer Science student at UBC with experience in software engineering, full-stack development, and building reliable software systems. Through his work on EduAI, he has gained hands-on experience across frontend, backend, database, and infrastructure development, with a particular focus on security, system reliability, and maintainable application architecture.",
    contribution:
      "Contributed to EduAI across the core platform, AI Tutor, and Question Maker, focusing on backend reliability, database integrity, AI service integration, and user management, while also resolving a multitude of bugs across the platform.",
    techStack: [
      "React",
      "TypeScript/JavaScript",
      "Node.js",
      "Prisma",
      "Docker",
      "Software Development",
    ],
    codeSnippet: "if (bug) { fix(); } else { sleep(); }",
    teams: ["development"],
  },
  {
    id: 19,
    role: "student",
    name: "Yibing Wang",
    highlight:
      "Makes sure no conversation gets lost: chats save, recover and pick up where they left off.",
    position: "Volunteer Developer",
    title: "Platform Chat & Reliability",
    image: "/yibing.jpg",
    biography:
      "Yibing is a fourth year Computer Science student at UBCO with a minor in Data Science. She is interested in AI and software development, particularly LLM systems, backend development, and building practical AI applications.",
    contribution:
      "Yibing strengthened EduAI's core chat experience by building its conversation persistence and recovery flow, allowing users to return to saved conversations without losing context. She also developed the long-output handling and Continue workflow, including restoring continuation state after reloads and preventing repeated continuations. She added regression tests around these flows to improve the reliability of long-running AI conversations.",
    techStack: ["TypeScript", "React", "Node.js", "PostgreSQL", "Vitest"],
    codeSnippet: "if (stuck) { snack(); tryAgain(); }",
    teams: ["development"],
  },
  {
    id: 20,
    role: "student",
    name: "Ehsan Babar",
    highlight: "Built Assistive Mode, which makes EduAI easier to read and focus on.",
    position: "Volunteer Developer",
    title: "Frontend, Accessibility & QA",
    image: "",
    biography:
      "Ehsan is a 4th-year Computer Science student and volunteer on EduAI during summer 2026. Worked on the main EduAI app, the shared UI library, and Question Maker.",
    contribution:
      "Ehsan joined as a volunteer and shipped features focused on accessibility. He built Assistive Mode, a setting that make the app easier to read and focus on (clearer text, highlighting the latest reply, optional focus mode, and an Accessibility tab in Settings that saves per account).",
    techStack: ["TypeScript", "React", "Node.js", "PostgreSQL", "Vitest"],
    codeSnippet:
      'if (scopeEvaluation.decision === "refuse") return buildScopeRefusalMessage(courseScopeContext);',
    teams: ["development"],
  },
  {
    id: 21,
    role: "student",
    name: "Kithe Kisia",
    highlight: "Redesigned how EduAI looks and feels, and piped Canvas content straight into it.",
    position: "Volunteer Developer",
    title: "UI/UX & Canvas Sync",
    image: "",
    biography:
      "Fourth-year Computer Science student at UBC Okanagan. Interested in full-stack development, system design, developing applicable user-friendly AI tools, project management, and building scalable software.",
    contribution:
      "Architected and executed the UI/UX overhaul for the EduAI core platform, mapping out modular component libraries to elevate user experience and platform navigation. Designed and contributed to the key interactions individuals have with the AI system on the frontend. Engineered automated Canvas LMS synchronization pipelines using TypeScript, Python, and PostgreSQL to integrate question banks into the core backend. Scoped and developed full-stack workflow mapping, bridging UI components, database architecture, and AI-driven capabilities for reliable delivery.",
    techStack: ["TypeScript", "React", "PostgreSQL", "Python", "Java", "Docker", "Canvas LMS API"],
    codeSnippet: "if (design.ships) { users.notice(); }",
    teams: ["development"],
  },
  {
    id: 22,
    role: "student",
    name: "Hashir Naimat",
    highlight:
      "Brings ideas to life with animated diagrams and simulations inside a cleaner AI tutor.",
    position: "Volunteer Developer",
    title: "AI Visuals & Tutor UI",
    image: "/hashir.jpg",
    biography:
      "Hashir Naimat is a first-year computer science and mathematics student at UBC and a recipient of the university's International Impact Award. He represented Pakistan at the International Mathematical Olympiad (IMO), for three consecutive years (2023–2025) and remains active in the Olympiad community. He founded and runs educational programs such as MathJack, an Olympiad training platform, and the Olympiad Math for Girls (OMG).",
    contribution:
      "At EduAI, Hashir has developed student-facing features and fixes, including course switching with unsent-message protection and state-management fixes for assessment workflows. He redesigned the AI tutoring interface to improve readability, navigation, responsiveness, and accessibility. He developed an interactive AI visualization prototype for animated educational diagrams, mathematical simulations, and algorithm walkthroughs using SVG and structured LLM outputs. He also evaluated UBC-hosted Qwen models, reduced visualization response size by 93% in a tested animation scenario, and added automated regression tests.",
    techStack: [
      "Python",
      "TypeScript",
      "C++",
      "React",
      "React Router",
      "Tailwind CSS",
      "PostgreSQL",
      "agentic AI workflows",
    ],
    codeSnippet: "while (alive) build(whatShouldExist());",
    teams: ["development"],
  },
  {
    id: 23,
    role: "student",
    name: "Carter Jeffries",
    highlight: "Tamed over 200 documents into one library people can actually navigate.",
    position: "Volunteer Developer",
    title: "Docs & Developer Experience",
    image: "/carter.jpg",
    biography:
      "Carter Jeffries is a second-year Computer Science student at UBC Okanagan and an independent software developer. Over the past year, he’s built invoicing software that tracks documents from draft to completion and automated the extraction and rendering of 3D game assets for a client. With UBCO Aerospace, he develops route-planning software for competition drones and a live log viewer that helps teammates see what the aircraft software is doing. At EduAI, he reorganized guides for students, instructors, and developers across the core platform, AI Tutor, and Question Maker.",
    contribution:
      "Carter designed and implemented a comprehensive restructuring of EduAI’s technical documentation across the Core platform, AI Tutor, and Question Maker. He reorganized over 200 files into a centralized, audience-oriented structure, improved developer onboarding and deployment guidance, and maintained compatibility with existing in-app help systems. His work focused on improving maintainability, accessibility of technical knowledge, and the developer experience.",
    techStack: ["TypeScript", "Node.js", "Markdown", "Mermaid", "Vitest", "Git"],
    codeSnippet: "while (itWorks) {\n    optimizeItAnyway();\n}",
    teams: ["development"],
  },
  // No profile yet: the card shows the name and the dialog skips empty sections.
  {
    id: 24,
    role: "student",
    name: "Soumil Chhabra",
    position: "Developer",
    title: "",
    image: "",
    biography: "",
    contribution: "",
    techStack: [],
    codeSnippet: "",
    teams: ["development"],
  },
  {
    id: 25,
    role: "student",
    name: "Mathijs Deelen",
    position: "Volunteer Developer",
    title: "",
    image: "",
    biography: "",
    contribution: "",
    techStack: [],
    codeSnippet: "",
    teams: ["development"],
  },
];

/**
 * Who was on the development team each term, by id, in display order: the lead
 * first, then everyone else. Development members in no term are listed as
 * earlier team members.
 */
export const TEAM_TERMS: {
  name: string;
  dates: string;
  leadRole: string;
  leads: number[];
  developers: number[];
}[] = [
  {
    name: "Winter Term 1",
    dates: "September – December 2026",
    leadRole: "Co-Project Manager",
    leads: [7, 24],
    developers: [16, 14, 22, 23, 25],
  },
  {
    name: "Winter Term 2",
    dates: "January – April 2027",
    leadRole: "Project Manager",
    leads: [24],
    developers: [17, 7],
  },
  {
    name: "Summer Term",
    dates: "May – August 2026",
    leadRole: "Project Lead",
    leads: [17],
    developers: [7, 15, 12, 16, 14, 13, 6, 18, 19, 20],
  },
];

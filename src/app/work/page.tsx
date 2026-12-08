import AltBadge from "@/components/alt_badge";
import { WorkExperienceSection } from "@/components/work/work";
import Image from "next/image";
import hdfcbankPng from "public/images/hdfcbank.png";
import finouxSvg from "public/images/finoux.svg";
import reclaimPng from "public/images/reclaim.png";

export const metadata = {
  title: "Work",
  description:
    "My work across full-stack platforms, AI agents, verification infrastructure, SDKs, and production systems.",
};

export default function WorkPage() {
  return (
    <section>
      <h1 className="font-medium text-2xl mb-8 tracking-tighter">My Work</h1>
      <div className="prose prose-neutral dark:prose-invert">
        <p>
          I build full-stack products and production systems, from data
          models and APIs to the UI, plus the SDKs and developer tools around
          them. My recent work focuses on AI agents and authenticated-data
          verification: making complex protocol and cryptographic systems
          secure, observable, and approachable for developers.
        </p>

        <h2 className="font-medium text-xl mt-8 mb-1 tracking-tighter">
          Impact
        </h2>
        <ul>
          <li>
            Helped grow Reclaim Protocol&apos;s <b>annual revenue to $2M+</b> in
            2026 through customer integrations, on a platform that has
            processed <b>more than five million verifications</b>.
          </li>
          <li>
            Shipped Reclaim&apos;s next-generation developer tooling: a
            self-serve platform, an MCP server for AI coding agents, and
            usage-based billing for faster integrations.
          </li>
          <li>
            Shipped OTT applications with <b>850,000+ combined downloads</b>,
            more than 126,000 combined monthly active users, and up to 99.85%
            crash-free users.
          </li>
          <li>
            Built a hospitality booking system that surpassed{" "}
            <b>₹753,000 in net revenue within two months</b> of launching for a
            single property.
          </li>
          <li>
            Contributed to Google&apos;s Flutter and Dart repositories, with work
            featured in Flutter&apos;s notable commits.
          </li>
        </ul>
        <WorkExperienceSection
          data={{
            organizationName: "Reclaim Protocol by CreatorOS (YC W21)",
            designationTitle: "Software Developer",
            years: {
              start: "Jun 2024",
            },
          }}
        >
          <p>
            <span className="not-prose">
              <AltBadge href="https://reclaimprotocol.org/">
                <Image
                  src={reclaimPng}
                  alt="Reclaim Protocol"
                  width="80"
                  height="20"
                  role="img"
                  aria-label="Reclaim Protocol"
                  className="inline-flex mr-1"
                />
              </AltBadge>
            </span>
            {" "}
            lets people prove facts about their authenticated data without
            handing over an entire account or document.
          </p>
          <ul>
            <li>
              Co author of Reclaim Builder, a full-stack TypeScript,
              Node.js, and PostgreSQL platform: an OpenAPI-first REST contract
              with generated clients and agent tools, typed SQL and migrations,
              a server-rendered UI, and deployment to AWS ECS and RDS.
            </li>
            <li>
              Designed agentic verification workflows that turn a
              natural-language claim into a working verification, with
              deterministic prompt rejection, host allow-lists, approvals
              bound to exact prompts, untrusted-tool-data handling, and
              personal-data masking before any model call.
            </li>
            <li>
              Built organization-scoped authorization, OAuth and email-OTP
              sign-in, hashed API tokens, AES-GCM secret storage, signed
              service tokens, encrypted callbacks, and log redaction.
            </li>
            <li>
              Built resilient async processing: Postgres-backed job queues with
              retries and idempotent handlers, webhook delivery with a
              dead-letter queue, idempotent billing webhooks, rate limiting,
              and caching. Instrumented it with OpenTelemetry traces,
              Prometheus metrics, audit events, and health checks.
            </li>
            <li>
              Shipped <code>@reclaimprotocol/agent</code>, a public MCP server
              generated from the OpenAPI spec that lets AI coding agents author,
              test, and publish verifications without handling raw secrets.
            </li>
            <li>
              Built <code>@reclaimprotocol/design</code>, Reclaim&apos;s design
              system library of design tokens, CSS components, custom elements,
              and icons, adopted across Reclaim&apos;s products and internal
              tools.
            </li>
            <li>
              Lead native and cross-platform SDK development across the Flutter
              in-app SDK and its Android, iOS, React Native, Capacitor, and
              Flutter distributions, the verifier App Clip, and the JavaScript
              and browser-extension SDKs, including versioned verification
              sessions, client capability negotiation, and proof delivery.
            </li>
            <li>
              Maintained the Flutter TEE operator plugin, which runs
              Reclaim&apos;s protocol through a Go library over FFI, shipping
              native libraries through Dart build hooks with a smaller native
              footprint.
            </li>
            <li>
              Conduct authorized black-box protocol research on mobile and web
              applications to prototype zkTLS-backed verification.
            </li>
          </ul>
        </WorkExperienceSection>
        <WorkExperienceSection
          data={{
            organizationName: "Finoux Solutions Pvt Ltd / HDFC Bank",
            designationTitle: "Senior Software Engineer",
            years: {
              start: "Nov 2022",
              end: "Aug 2024",
            },
          }}
        >
          <p>
            <span className="not-prose">
              <AltBadge href="https://www.finoux.com/">
                <Image
                  src={finouxSvg}
                  alt="Finoux"
                  width="80"
                  height="20"
                  role="img"
                  aria-label="Finoux"
                  className="inline-flex mr-1"
                />
              </AltBadge>
            </span>
            {" "}
            develops enterprise fintech products for organizations in the BFSI
            sector.
          </p>
          <ul>
            <li>
              Led the software development of{" "}
              <span className="not-prose">
                <AltBadge href="https://www.finoux.com/">
                  <Image
                    src={hdfcbankPng}
                    alt="HDFC Bank"
                    width="116"
                    height="20"
                    role="img"
                    aria-label="HDFC Bank"
                    className="inline-flex mr-1"
                  />
                </AltBadge>
              </span>
              &apos;s Banking-as-a-Service products. Owned delivery from proofs of
              concept and high- and low-level design through implementation and
              team coordination.
            </li>
            <li>
              Built and maintained enterprise mobile, web, and backend systems
              using Flutter, Ionic/Cordova, React, Redux Toolkit, Node.js,
              NestJS, PostgreSQL, and Docker Compose, including the HDFC Bank
              Home Loans application.
            </li>
            <li>
              Led development of a documented, maintainable full-stack
              enterprise platform and mentored engineers across mobile and web
              delivery.
            </li>
            <li>
              Developed Flutter/Android and Ionic/Android plugins alongside
              reusable TypeScript, Dart, and Flutter packages.
            </li>
            <li>
              Created Bash, Python, Dart, and JavaScript tooling for local
              development and CI/CD, improving repeatability across development
              and release workflows.
            </li>
            <li>
              Led and mentored the Flutter team, reviewed implementations, and
              coordinated delivery across product surfaces.
            </li>
          </ul>
        </WorkExperienceSection>
        <WorkExperienceSection
          data={{
            organizationName: "Binary Numbers Itzone LLP",
            designationTitle: "Senior Software Developer",
            years: {
              start: "Aug 2020",
              end: "Nov 2022",
            },
          }}
        >
          <p>
            Binary Numbers is a product engineering and application development
            company.
          </p>
          <p className="text-neutral-600 dark:text-neutral-400 text-sm">
            Senior Software Developer, Apr 2022 - Nov 2022 · Junior Software
            Developer, Jun 2021 - Mar 2022 · Software Developer Intern, Aug 2020
            - May 2021
          </p>
          <ul>
            <li>
              Earned two promotions in under two years, progressing from intern
              to senior developer while taking ownership of architecture,
              delivery planning, mentoring, and project velocity.
            </li>
            <li>
              Shipped more than nine applications, including four
              internationalized products, while collaborating across four or
              more teams and retaining every client during the two-year period.
            </li>
            <li>
              Built reusable Flutter and Node.js foundations, private packages,
              native plugins, container configurations, deployment automation,
              and test infrastructure.
            </li>
            <li>
              Integrated Razorpay, Amazon in-app purchases, and other payment
              gateways across Kotlin, Flutter, and Express.js systems, and
              built content-delivery tooling for OTT applications.
            </li>
            <li>
              Diagnosed memory leaks, unreachable code, and state-management
              failures, and shipped applications across Android, iOS, Android
              TV, and Fire TV.
            </li>
          </ul>
        </WorkExperienceSection>
        <WorkExperienceSection
          data={{
            organizationName: "Kootumb Multimedia Pvt Ltd",
            designationTitle: "Flutter Developer Intern",
            years: {
              start: "Aug 2019",
              end: "Feb 2020",
            },
          }}
        >
          <p>Kootumb is a web and application development consultancy.</p>
          <ul>
            <li>
              Built a serverless Flutter and Firebase social-application
              prototype with authentication, cloud storage, crash analytics,
              state management, privacy controls, and retry behavior.
            </li>
            <li>
              Translated wireframes and UI prototypes into responsive
              interfaces and tested public and private user flows across
              multiple accounts.
            </li>
          </ul>
        </WorkExperienceSection>

        <hr className="my-6 border-neutral-100 dark:border-neutral-800" />
        <h2 className="font-medium text-xl mb-1 tracking-tighter">
          Side projects
        </h2>
        <p className="text-neutral-600 dark:text-neutral-400 text-sm">
          Product engineering and operations
        </p>
        <p>
          Alongside my primary role, I build and operate production products
          for small businesses and specialist teams.
        </p>
        <ul>
          <li>
            <b>Manufacturing operations platform:</b> live in production for a
            manufacturer, covering inventory, purchasing, production runs,
            batch traceability, sales, returns, and reconciliation on a
            double-entry stock ledger enforced in PostgreSQL. I&apos;m now
            developing it into a white-label product for more manufacturers.
          </li>
          <li>
            <b>Hospitality booking system:</b> a production platform with
            React, Node.js, PostgreSQL, online payments, authentication,
            availability management, admin workflows, notifications, and rate
            limiting.
          </li>
          <li>
            <b>Physiotherapy care platform:</b> a production patient website
            and staff console with a Go API, PostgreSQL, Firebase
            authentication, Google Cloud deployment, and generated API clients.
          </li>
        </ul>

        <hr className="my-6 border-neutral-100 dark:border-neutral-800" />
        <h2 className="font-medium text-xl mb-1 tracking-tighter">
          Open source
        </h2>
        <p>
          I contribute to developer libraries and tools across Dart, Flutter,
          TypeScript, Go, Kotlin, C/C++, and Python. My contributions to
          Google&apos;s Flutter and Dart repositories have also appeared in
          Flutter&apos;s notable commits.
        </p>

        <hr className="my-6 border-neutral-100 dark:border-neutral-800" />
        <h2 className="font-medium text-xl mb-1 tracking-tighter">Education</h2>
        <ul>
          <li>
            <b>Master of Computer Applications, Computer Science</b> — Manipal
            Institute of Technology, Mar 2023 - Jun 2025.
          </li>
          <li>
            <b>Bachelor of Science, Information Technology</b> — Nagindas
            Khandwala College, Jun 2018 - May 2021; CGPA 8.49/10, Grade A.
          </li>
        </ul>
      </div>
    </section>
  );
}

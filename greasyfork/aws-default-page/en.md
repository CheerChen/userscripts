Skip AWS service dashboards: opening a service takes you straight to the page you actually use, such as EC2 → Instances.

## Features

- Redirects a service's home or dashboard page to a preset page (EC2 instances, RDS databases, Lambda functions, DynamoDB tables, CloudWatch log groups, and more).
- Leaves deeper pages alone, so it never loops or interrupts navigation.
- Works with the console's single-page navigation, not only full page loads.
- The service-to-page table is a short list at the top of the script.

## Usage

1. Install and open any AWS console service; supported services jump to their default page.
2. To change or add a service, edit the table at the top of the script (`'servicename': '/path/to/default/page'`).

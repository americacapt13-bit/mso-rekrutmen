import {
  EntityNotFoundException,
  IClockPort,
  IDepartmentRepository,
  IJobVacancyRepository,
} from '../../../../../application/ports';
import { InvalidVacancySlugException, VacancySlug } from '../../../domain';
import {
  GetPublicVacancyDetailQuery,
  PublicVacancyDetailDto,
  toPublicVacancySummary,
} from '../../dtos/vacancy.dtos';

export class GetPublicVacancyDetailUseCase {
  constructor(
    private readonly vacancyRepo: IJobVacancyRepository,
    private readonly departmentRepo: IDepartmentRepository,
    private readonly clock: IClockPort
  ) {}

  public async execute(query: GetPublicVacancyDetailQuery): Promise<PublicVacancyDetailDto> {
    let slug: VacancySlug;
    try {
      slug = VacancySlug.create(query.slug);
    } catch (error) {
      if (error instanceof InvalidVacancySlugException) {
        throw new EntityNotFoundException('JobVacancy', query.slug);
      }
      throw error;
    }
    const vacancy = await this.vacancyRepo.findBySlug(slug.getValue());
    if (!vacancy || !vacancy.isOpenForApplication(this.clock.now())) {
      throw new EntityNotFoundException('JobVacancy', query.slug);
    }
    const department = await this.departmentRepo.findById(vacancy.departmentId);
    if (!department) {
      throw new EntityNotFoundException('JobVacancy', query.slug);
    }
    return {
      ...toPublicVacancySummary(vacancy),
      description: vacancy.description,
      requirements: vacancy.requirements,
      department: { id: department.id, name: department.name, code: department.code },
    };
  }
}
